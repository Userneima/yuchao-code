package expo.modules.t3nativecontrols;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

/** Session-only sparse MP4 cache. Keep file offsets and revision checks identical to iOS. */
final class T3VideoRanges {
  private static final int BLOCK = 256 * 1024;
  private static final long CAPACITY = 512L * 1024 * 1024;
  private final File directory;
  private final Map<String, Entry> entries = new LinkedHashMap<>(32, 0.75f, true);
  private final Map<String, Lease> leases = new HashMap<>();
  private final ThreadPoolExecutor readers = new ThreadPoolExecutor(
      12, 12, 15, TimeUnit.SECONDS, new ArrayBlockingQueue<>(24));
  private final ExecutorService saves = Executors.newFixedThreadPool(3);

  T3VideoRanges(File cache) {
    readers.allowCoreThreadTimeOut(true);
    directory = new File(cache, "t3-video-ranges");
    File[] stale = directory.listFiles();
    if (stale != null) for (File file : stale) file.delete();
  }

  private static HttpURLConnection request(URL url, int start, int end) throws IOException {
    HttpURLConnection connection = (HttpURLConnection) url.openConnection();
    connection.setConnectTimeout(15000);
    connection.setReadTimeout(30000);
    connection.setInstanceFollowRedirects(false);
    connection.setUseCaches(false);
    connection.setRequestProperty("Range", "bytes=" + start + "-" + end);
    connection.setRequestProperty("Accept-Encoding", "identity");
    return connection;
  }

  private static final class Entry {
    final String revision;
    final int size;
    final File file;
    final BitSet ready = new BitSet();
    final Map<Integer, FutureTask<byte[]>> pending = new ConcurrentHashMap<>();
    final AtomicInteger written = new AtomicInteger();
    volatile URL url;
    volatile int pins;
    volatile long generation;
    final Set<HttpURLConnection> transfers = ConcurrentHashMap.newKeySet();
    final AtomicInteger urgent = new AtomicInteger();

    Entry(URL url, String revision, int size, File file) {
      this.url = url;
      this.revision = revision;
      this.size = size;
      this.file = file;
    }

    synchronized int next() { return ready.nextClearBit(0); }

    byte[] block(int index, Lease lease) throws Exception {
      FutureTask<byte[]> task;
      FutureTask<byte[]> other;
      synchronized (this) {
        if (lease.closed) throw new IOException("Closed video");
        long owner = generation;
        task = new FutureTask<>(() -> readOrFetch(index, owner));
        other = pending.putIfAbsent(index, task);
      }
      if (other != null) return other.get();
      try {
        task.run();
        return task.get();
      } finally {
        pending.remove(index, task);
      }
    }

    private byte[] readOrFetch(int index, long owner) throws IOException {
      int start = index * BLOCK;
      int length = Math.min(BLOCK, size - start);
      int end = start + length - 1;
      byte[] data = new byte[length];
      synchronized (this) {
        if (ready.get(index)) {
          try (RandomAccessFile in = new RandomAccessFile(file, "r")) {
            in.seek(start);
            in.readFully(data);
          }
          return data;
        }
      }
      HttpURLConnection connection = request(url, start, end);
      transfers.add(connection);
      try {
        if (pins == 0 || owner != generation) throw new IOException("Closed video");
        if (connection.getResponseCode() != 206 ||
            !revision.equals(connection.getHeaderField("X-T3-Video-Revision")) ||
            !("bytes " + start + "-" + end + "/" + size).equals(connection.getHeaderField("Content-Range"))) {
          throw new IOException("Video changed during transfer");
        }
        try (DataInputStream in = new DataInputStream(connection.getInputStream())) {
          in.readFully(data);
          if (in.read() != -1) throw new IOException("Unexpected range length");
        }
      } finally {
        transfers.remove(connection);
        connection.disconnect();
      }
      synchronized (this) {
        if (owner != generation) throw new IOException("Closed video");
        if (ready.get(index)) return data;
        try (RandomAccessFile out = new RandomAccessFile(file, "rw")) {
          out.seek(start);
          out.write(data);
        }
        ready.set(index);
        written.addAndGet(length);
      }
      return data;
    }
  }

  Map<String, String> open(String uri, boolean save) throws IOException {
    URL remote = new URL(uri);
    if (!("https".equals(remote.getProtocol()) || "http".equals(remote.getProtocol())) ||
        !remote.getPath().contains("/api/assets/")) return null;
    HttpURLConnection probe = request(remote, 0, 0);
    String revision;
    int size;
    try {
      if (probe.getResponseCode() != 206) return null;
      revision = probe.getHeaderField("X-T3-Video-Revision");
      String range = probe.getHeaderField("Content-Range");
      if (revision == null || !revision.matches("[a-fA-F0-9]{64}") ||
          range == null || !range.matches("bytes 0-0/[0-9]{1,10}")) return null;
      long total = Long.parseLong(range.substring(10));
      if (total <= 0 || total > CAPACITY) return null;
      size = (int) total;
      try (InputStream in = probe.getInputStream()) {
        if (in.read() < 0 || in.read() != -1) return null;
      }
    } finally {
      probe.disconnect();
    }
    synchronized (this) {
      String key = remote.getProtocol() + "://" + remote.getAuthority() + "/" + revision + "/" + size;
      entries.values().removeIf(old -> !old.file.exists());
      Entry entry = entries.get(key);
      if (entry == null || !entry.file.exists()) {
        long reserved = 0;
        for (Entry old : entries.values()) reserved += old.size;
        Iterator<Entry> victims = entries.values().iterator();
        while (entries.size() >= 24 || reserved + size > CAPACITY) {
          if (!victims.hasNext()) return null;
          Entry old = victims.next();
          if (old.pins != 0 || !old.pending.isEmpty()) continue;
          if (old.file.exists() && !old.file.delete()) continue;
          reserved -= old.size;
          victims.remove();
        }
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("No cache directory");
        String suffix = remote.getPath().toLowerCase(Locale.ROOT).endsWith(".mov") ? ".mov" : ".mp4";
        entry = new Entry(remote, revision, size, File.createTempFile("clip", suffix, directory));
        entries.put(key, entry);
      }
      entry.url = remote;
      String id = UUID.randomUUID().toString();
      Lease lease = new Lease(entry, id);
      Map<String, String> result = new HashMap<>();
      result.put("id", id);
      result.put("size", Integer.toString(size));
      result.put("bytes", Integer.toString(entry.written.get()));
      result.put("uri", save || entry.written.get() == size
          ? "file://" + entry.file.getAbsolutePath() : lease.listen());
      entry.pins++;
      leases.put(id, lease);
      return result;
    }
  }

  int advance(String id) throws Exception {
    Lease lease;
    synchronized (this) { lease = leases.get(id); }
    if (lease == null) throw new IOException("Closed video");
    Entry entry = lease.entry;
    int before = entry.written.get();
    while (entry.urgent.get() > 0 && !lease.closed && entry.written.get() == before) Thread.sleep(15);
    if (lease.closed) throw new IOException("Closed video");
    if (entry.written.get() != before) return entry.written.get();
    int index = entry.next();
    List<Future<?>> batch = new ArrayList<>();
    for (int i = index; i < index + 3 && i * BLOCK < entry.size; i++) {
      final int block = i;
      batch.add(saves.submit(() -> {
        if (!lease.closed) entry.block(block, lease);
        return null;
      }));
    }
    for (Future<?> task : batch) task.get();
    return entry.written.get();
  }

  synchronized void closeAll() {
    for (String id : new ArrayList<>(leases.keySet())) {
      try { close(id); } catch (IOException ignored) { /* Already closed. */ }
    }
    readers.shutdownNow();
    saves.shutdownNow();
  }

  void close(String id) throws IOException {
    Lease lease;
    List<HttpURLConnection> retired = Collections.emptyList();
    synchronized (this) {
      lease = leases.remove(id);
      if (lease == null) return;
      lease.closed = true;
      Entry entry = lease.entry;
      synchronized (entry) {
        if (--entry.pins == 0) {
          entry.generation++;
          for (FutureTask<byte[]> task : entry.pending.values()) task.cancel(true);
          entry.pending.clear();
          retired = new ArrayList<>(entry.transfers);
        }
      }
    }
    // Do not hold the cache lock during socket teardown or disconnect a new lease.
    try {
      for (Socket socket : lease.clients) {
        try { socket.close(); } catch (IOException ignored) { /* Close the remaining clients. */ }
      }
    } finally {
      try { if (lease.server != null) lease.server.close(); }
      finally { for (HttpURLConnection transfer : retired) transfer.disconnect(); }
    }
  }

  private final class Lease {
    final Entry entry;
    final String path;
    volatile boolean closed;
    final Set<Socket> clients = ConcurrentHashMap.newKeySet();
    ServerSocket server;

    Lease(Entry entry, String id) {
      this.entry = entry;
      this.path = "/" + id + "/" + entry.file.getName();
    }

    String listen() throws IOException {
      server = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"));
      Thread listener = new Thread(() -> {
        while (!closed) {
          try {
            Socket socket = server.accept();
            try { readers.execute(() -> serve(socket)); }
            catch (RejectedExecutionException busy) { socket.close(); }
          } catch (IOException stopped) { return; }
        }
      }, "T3 video ranges");
      listener.setDaemon(true);
      listener.start();
      return "http://127.0.0.1:" + server.getLocalPort() + path;
    }

    void serve(Socket socket) {
      clients.add(socket);
      try (Socket client = socket) {
        if (closed) return;
        client.setSoTimeout(5000);
        BufferedInputStream in = new BufferedInputStream(client.getInputStream());
        StringBuilder header = new StringBuilder();
        while (header.length() < 16384) {
          int b = in.read();
          if (b < 0) return;
          header.append((char)b);
          int n = header.length();
          if (b == 10 && n >= 4 && header.substring(n-4).equals("\r\n\r\n")) break;
        }
        if (header.length() >= 16384) return;
        String[] lines = header.toString().split("\r\n");
        String[] words = lines[0].split(" ");
        if (words.length != 3 || !words[1].equals(path) ||
            !(words[0].equals("GET") || words[0].equals("HEAD"))) return;
        boolean partial = false;
        int start = 0, end = entry.size - 1;
        for (String line : lines) {
          if (!line.regionMatches(true, 0, "Range:", 0, 6)) continue;
          String range = line.substring(6).trim();
          if (!range.matches("bytes=[0-9]*-[0-9]*")) return;
          String[] bounds = range.substring(6).split("-", -1);
          partial = true;
          if (bounds[0].isEmpty()) start = Math.max(0, entry.size - (int)Math.min(Integer.MAX_VALUE,Long.parseLong(bounds[1])));
          else {
            start = Integer.parseInt(bounds[0]);
            if (!bounds[1].isEmpty()) end = Math.min(end, (int)Math.min(Integer.MAX_VALUE,Long.parseLong(bounds[1])));
          }
        }
        OutputStream out = client.getOutputStream();
        if (start > end) {
          out.write(("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" +
              entry.size + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
          return;
        }
        String status = partial ? "206 Partial Content\r\nContent-Range: bytes " + start + "-" +
            end + "/" + entry.size : "200 OK";
        String mime = path.endsWith(".mov") ? "video/quicktime" : "video/mp4";
        out.write(("HTTP/1.1 " + status + "\r\nContent-Length: " + (end-start+1) +
            "\r\nAccept-Ranges: bytes\r\nContent-Type: " + mime +
            "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        if ("HEAD".equals(words[0])) return;
        while (!closed && start <= end) {
          byte[] data;
          entry.urgent.incrementAndGet();
          try { data = entry.block(start / BLOCK, this); }
          finally { entry.urgent.decrementAndGet(); }
          int offset = start % BLOCK;
          int length = Math.min(data.length - offset, end - start + 1);
          out.write(data, offset, length);
          start += length;
        }
      } catch (Exception ignored) {
        // Player cancelled, or upstream failed. Closing early signals a short response.
      } finally {
        clients.remove(socket);
      }
    }
  }
}
