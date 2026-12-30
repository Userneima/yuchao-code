import Foundation
import Network

// One sparse file per verified revision. The bitmap lives only in this process;
// after a crash no unverified hole is ever mistaken for a completed download.
actor T3VideoRanges {
  static let shared = T3VideoRanges()
  static let blockSize = 256 * 1024
  private let capacity = 512 * 1024 * 1024
  private let root: URL
  private var entries: [String: Entry] = [:]
  private var leases: [String: (Entry, NWListener?)] = [:]
  private var connections: [String: [ObjectIdentifier: NWConnection]] = [:]
  private final class SameHost: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
      completionHandler: @escaping (URLRequest?) -> Void
    ) { completionHandler(nil) }
  }
  private static let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.timeoutIntervalForRequest = 30
    return URLSession(configuration: config, delegate: SameHost(), delegateQueue: nil)
  }()

  init(
    directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("t3-video-ranges")
  ) {
    root = directory
    try? FileManager.default.removeItem(at: directory)
  }

  private final class Entry {
    let revision: String
    let size: Int
    let file: URL
    let handle: FileHandle
    var remote: URL
    var blocks = Set<Int>()
    var inflight: [Int: Task<Data, Error>] = [:]
    var bytes = 0
    var next = 0
    var used = Date()
    var pins = 0
    var urgent = 0

    init(_ url: URL, revision: String, size: Int, file: URL) throws {
      self.revision = revision
      self.size = size
      self.remote = url
      self.file = file
      guard FileManager.default.createFile(atPath: file.path, contents: nil) else {
        throw CocoaError(.fileWriteUnknown)
      }
      handle = try FileHandle(forUpdating: file)
    }
  }

  private static func request(_ url: URL, _ first: Int, _ last: Int) -> URLRequest {
    var request = URLRequest(url: url)
    request.setValue("bytes=\(first)-\(last)", forHTTPHeaderField: "Range")
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    return request
  }

  func open(_ url: URL, save: Bool) async throws -> [String: String]? {
    guard ["https", "http"].contains(url.scheme), url.path.contains("/api/assets/") else {
      return nil
    }
    let (probe, response) = try await Self.session.bytes(for: Self.request(url, 0, 0))

    guard let http = response as? HTTPURLResponse, http.statusCode == 206,
      let revision = http.value(forHTTPHeaderField: "X-T3-Video-Revision"),
      revision.count == 64, revision.allSatisfy({ $0.isHexDigit }),
      let range = http.value(forHTTPHeaderField: "Content-Range"),
      range.hasPrefix("bytes 0-0/"), let size = Int(range.dropFirst(10)),
      size > 0, size <= capacity
    else {
      probe.task.cancel()
      return nil
    }
    var it = probe.makeAsyncIterator()
    guard try await it.next() != nil, try await it.next() == nil else { return nil }
    entries = entries.filter { FileManager.default.fileExists(atPath: $0.value.file.path) }
    let key = "\(url.scheme ?? "")://\(url.host ?? ""):\(url.port ?? 0)/\(revision)/\(size)"
    let entry: Entry
    if let existing = entries[key], FileManager.default.fileExists(atPath: existing.file.path) {
      entry = existing
      entry.remote = url
    } else {
      while entries.count >= 24 || entries.values.reduce(0, { $0 + $1.size }) + size > capacity {
        guard
          let oldest = entries.filter({ $0.value.pins == 0 && $0.value.inflight.isEmpty })
            .min(by: { $0.value.used < $1.value.used })
        else { return nil }
        let file = oldest.value.file
        if FileManager.default.fileExists(atPath: file.path) {
          try FileManager.default.removeItem(at: file)
        }
        entries.removeValue(forKey: oldest.key)
      }
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let ext = url.pathExtension.lowercased() == "mov" ? "mov" : "mp4"
      let path = root.appendingPathComponent(UUID().uuidString + "." + ext)
      entry = try Entry(url, revision: revision, size: size, file: path)
      entries[key] = entry
    }
    let id = UUID().uuidString
    entry.pins += 1
    entry.used = Date()
    var uri = entry.file.absoluteString
    var listener: NWListener?
    if !save && entry.bytes < size {
      do {
        let local = try await listen(id)
        listener = local
        guard let port = local.port else { throw URLError(.cannotConnectToHost) }
        uri = "http://127.0.0.1:\(port)/\(id)/clip.\(entry.file.pathExtension)"
      } catch {
        entry.pins -= 1
        throw error
      }
    }
    leases[id] = (entry, listener)
    return ["id": id, "uri": uri, "size": String(size), "bytes": String(entry.bytes)]
  }

  func closeAll() {
    for id in Array(leases.keys) { close(id) }
  }

  func close(_ id: String) {
    guard let (entry, listener) = leases.removeValue(forKey: id) else { return }
    listener?.cancel()
    connections.removeValue(forKey: id)?.values.forEach { $0.cancel() }
    entry.pins -= 1
    entry.used = Date()
    if entry.pins == 0 {
      let retired = entry.inflight
      entry.inflight.removeAll()
      for task in retired.values { task.cancel() }
    }
  }

  // Leave connection slots available for seeks. Do not enqueue another save
  // batch while the player is waiting on an uncached range.
  func advance(_ id: String) async throws -> Int {
    guard let (entry, _) = leases[id] else { throw CancellationError() }
    let previous = entry.bytes
    while entry.urgent > 0 && entry.bytes == previous {
      guard leases[id] != nil else { throw CancellationError() }
      try await Task.sleep(for: .milliseconds(15))
    }
    if entry.bytes == previous && entry.bytes < entry.size {
      let first = entry.next
      async let second: Void = fill(id, first + 1)
      async let third: Void = fill(id, first + 2)
      try await fill(id, first)
      _ = try await (second, third)
    }
    return entry.bytes
  }

  private func fill(_ id: String, _ index: Int) async throws {
    guard let (entry, _) = leases[id] else { throw CancellationError() }
    if index * Self.blockSize < entry.size && !entry.blocks.contains(index) {
      _ = try await block(entry, index)
    }
  }

  private func playbackBlock(_ entry: Entry, _ index: Int) async throws -> Data {
    entry.urgent += 1
    defer { entry.urgent -= 1 }
    return try await block(entry, index)
  }

  private func block(_ entry: Entry, _ index: Int) async throws -> Data {
    let offset = index * Self.blockSize
    let length = min(Self.blockSize, entry.size - offset)
    guard length > 0 else { throw URLError(.badServerResponse) }
    if entry.blocks.contains(index) {
      try entry.handle.seek(toOffset: UInt64(offset))
      guard let data = try entry.handle.read(upToCount: length), data.count == length else {
        throw CocoaError(.fileReadCorruptFile)
      }
      return data
    }
    if let task = entry.inflight[index] { return try await task.value }
    let task = Task { try await self.fetchBlock(entry, index, offset, length) }
    entry.inflight[index] = task
    // A cancelled transfer can unwind after its replacement has already started.
    defer { if entry.inflight[index] == task { entry.inflight[index] = nil } }
    return try await task.value
  }

  // Only this actor may seek, write and publish the completed block. Network
  // reads can overlap but the shared file cursor must never race another write.
  private func fetchBlock(_ entry: Entry, _ index: Int, _ offset: Int, _ length: Int) async throws
    -> Data
  {
    let end = offset + length - 1
    try Task.checkCancellation()
    let (data, response) = try await Self.session.data(
      for: Self.request(entry.remote, offset, end))
    try Task.checkCancellation()
    guard let http = response as? HTTPURLResponse, http.statusCode == 206,
      http.value(forHTTPHeaderField: "X-T3-Video-Revision") == entry.revision,
      http.value(forHTTPHeaderField: "Content-Range") == "bytes \(offset)-\(end)/\(entry.size)",
      data.count == length
    else { throw URLError(.badServerResponse) }
    if entry.blocks.contains(index) { return data }
    try entry.handle.seek(toOffset: UInt64(offset))
    try entry.handle.write(contentsOf: data)
    entry.blocks.insert(index)
    entry.bytes += length
    while entry.blocks.contains(entry.next) { entry.next += 1 }
    return data
  }

  private func restore(_ id: String, port: NWEndpoint.Port) async {
    guard let (entry, old) = leases[id], old != nil else { return }
    if let listener = try? await listen(id, port: port) {
      if leases[id] == nil { listener.cancel() } else { leases[id] = (entry, listener) }
    }
  }

  private func listen(_ id: String, port: NWEndpoint.Port = .any) async throws -> NWListener {
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    let parameters = NWParameters(tls: nil, tcp: tcp)
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port)
    let listener = try NWListener(using: parameters)
    listener.newConnectionHandler = { [weak self] connection in
      connection.start(queue: .global(qos: .userInitiated))
      Task { await self?.serve(connection, id) }
    }
    return try await withCheckedThrowingContinuation { continuation in
      listener.stateUpdateHandler = { [weak self, listener] state in
        switch state {
        case .ready:
          if let localPort = listener.port {
            listener.stateUpdateHandler = { [weak self, weak listener] next in
              if case .failed = next {
                listener?.cancel()
                Task { await self?.restore(id, port: localPort) }
              }
            }
          }
          continuation.resume(returning: listener)
        case .failed(let error), .waiting(let error):
          listener.stateUpdateHandler = nil
          listener.cancel()
          continuation.resume(throwing: error)
        default: break
        }
      }
      listener.start(queue: DispatchQueue(label: "t3.video.listener"))
    }
  }

  private func serve(_ connection: NWConnection, _ id: String) async {
    let key = ObjectIdentifier(connection)
    connections[id, default: [:]][key] = connection
    defer {
      connections[id]?[key] = nil
      connection.cancel()
    }
    guard let (entry, _) = leases[id] else { return }
    do {
      var header = Data()
      let timeout = Task {
        try await Task.sleep(for: .seconds(5))
        connection.cancel()
      }
      defer { timeout.cancel() }
      while header.range(of: Data("\r\n\r\n".utf8)) == nil {
        let part: Data = try await withCheckedThrowingContinuation { continuation in
          connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, error in
            if let data, !data.isEmpty {
              continuation.resume(returning: data)
            } else {
              continuation.resume(throwing: error ?? URLError(.badURL) as Error)
            }
          }
        }
        header.append(part)
        if header.count > 16384 { return }
      }
      timeout.cancel()
      let lines = String(decoding: header, as: UTF8.self).components(separatedBy: "\r\n")
      let words = lines[0].split(separator: " ")
      guard words.count == 3, words[0] == "GET" || words[0] == "HEAD",
        words[1] == "/\(id)/clip.\(entry.file.pathExtension)"
      else { return }
      let range = lines.first { $0.lowercased().hasPrefix("range:") }
      var start = 0
      var end = entry.size - 1
      if let range {
        let field = range.dropFirst(6).trimmingCharacters(in: .whitespaces)
        guard field.hasPrefix("bytes=") else { return }
        let parts = field.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 2 else { return }
        if parts[0].isEmpty, let count = Int(parts[1]), count > 0 {
          start = max(0, entry.size - count)
        } else {
          guard let first = Int(parts[0]), first >= 0 else { return }
          start = first
          if !parts[1].isEmpty { end = min(end, Int(parts[1]) ?? -1) }
        }
        if start > end {
          try await send(
            connection,
            Data(
              "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */\(entry.size)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .utf8))
          return
        }
      }
      let mime = entry.file.pathExtension == "mov" ? "video/quicktime" : "video/mp4"
      var reply =
        range == nil
        ? "HTTP/1.1 200 OK\r\n"
        : "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes \(start)-\(end)/\(entry.size)\r\n"
      reply +=
        "Accept-Ranges: bytes\r\nContent-Type: \(mime)\r\nContent-Length: \(end-start+1)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
      try await send(connection, Data(reply.utf8))
      if words[0] == "HEAD" { return }
      while start <= end && leases[id] != nil {
        let index = start / Self.blockSize
        // While saving, overlap the first reads needed by a distant seek. These
        // are bytes the save already needs. Don't prefetch for playback alone.
        if index > entry.next && !entry.blocks.contains(index) && entry.inflight.count < 5
          && leases.values.contains(where: { $0.0 === entry && $0.1 == nil })
        {
          for ahead in (index + 1)...(index + 2) where ahead <= end / Self.blockSize {
            Task {
              guard leases[id] != nil, !entry.blocks.contains(ahead), entry.inflight.count < 6
              else { return }
              _ = try? await block(entry, ahead)
            }
          }
        }
        let data = try await playbackBlock(entry, index)
        let slice = data.dropFirst(start % Self.blockSize).prefix(end - start + 1)
        try await send(connection, Data(slice))
        start += slice.count
      }
    } catch { return }
  }

  private func send(_ connection: NWConnection, _ data: Data) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      connection.send(
        content: data,
        completion: .contentProcessed { error in
          if let error { continuation.resume(throwing: error) } else { continuation.resume() }
        })
    }
  }
}
