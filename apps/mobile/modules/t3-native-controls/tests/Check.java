package expo.modules.t3nativecontrols;
import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.util.*;
public final class Check {
  static byte[] range(String url, int first, int last) throws Exception {
    HttpURLConnection c = (HttpURLConnection)new URL(url).openConnection();
    c.setReadTimeout(2000);
    c.setRequestProperty("Range","bytes="+first+"-"+last);
    if(c.getResponseCode()!=206) throw new AssertionError(c.getResponseCode());
    try(DataInputStream in = new DataInputStream(c.getInputStream())) {
      byte[] bytes = new byte[last-first+1];
      in.readFully(bytes); return bytes;
    } finally {c.disconnect();}
  }
  public static void main(String[] args) throws Exception {
    T3VideoRanges cache = new T3VideoRanges(new File("java-test"));
    byte[] data = Files.readAllBytes(Paths.get("sample.mp4"));
    Map<String,String> slow = cache.open(args[0]+"/cancel/test.mp4",true);
    java.util.concurrent.FutureTask<Integer> pending =
        new java.util.concurrent.FutureTask<>(() -> cache.advance(slow.get("id")));
    new Thread(pending).start();
    HttpURLConnection started = (HttpURLConnection)new URL(args[0]+"/started").openConnection();
    if (started.getResponseCode()!=204) throw new AssertionError("No transfer");
    started.disconnect();
    cache.close(slow.get("id"));
    Map<String,String> retry = cache.open(args[0]+"/retry/test.mp4",true);
    if (cache.advance(retry.get("id")) != 3*262144) throw new AssertionError("Retry");
    cache.close(retry.get("id"));
    Map<String,String> p = cache.open(args[0],false);
    String player = p.get("uri");
    URL local = new URL(player);
    List<Socket> held = new ArrayList<>();
    try {
      for (int i=0; i<6; i++) held.add(new Socket(local.getHost(), local.getPort()));
      if (!Arrays.equals(range(player,0,9999),Arrays.copyOf(data,10000))) throw new AssertionError();
    } finally {
      for (Socket socket : held) socket.close();
    }
    Map<String,String> s = cache.open(args[0]+"?signature=b",true);
    if (Integer.parseInt(s.get("bytes"))!=262144) throw new AssertionError();
    cache.advance(s.get("id")); cache.close(s.get("id"));
    if (!Arrays.equals(range(player,4400000,4499999),Arrays.copyOfRange(data,4400000,4500000))) throw new AssertionError();
    s=cache.open(args[0],true);
    if (Integer.parseInt(s.get("bytes"))!=6*262144) throw new AssertionError();
    cache.close(p.get("id"));
    while (cache.advance(s.get("id"))<data.length) {}
    if (!Arrays.equals(data,Files.readAllBytes(Paths.get(URI.create(s.get("uri")))))) throw new AssertionError();
    cache.close(s.get("id"));
    p = cache.open(args[0],false);
    if (!p.get("uri").startsWith("file:")) throw new AssertionError();
    cache.close(p.get("id"));
    System.out.println("Android ranges: playback -> save -> cancel -> seek -> resume -> local replay verified");
    System.exit(0);
  }
}
