import Foundation

@main struct Isolation {
  static func main() async throws {
    let url = URL(string: CommandLine.arguments[1])!
    let directory = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
      .appendingPathComponent("isolation")
    let cache = T3VideoRanges(directory: directory)
    let slow = try await cache.open(url.appendingPathComponent("cancel/test.mp4"), save: true)!
    let pending = Task { try await cache.advance(slow["id"]!) }
    let (_, response) = try await URLSession.shared.data(from: url.appendingPathComponent("started"))
    precondition((response as? HTTPURLResponse)?.statusCode == 204)
    await cache.close(slow["id"]!)
    let retry = try await cache.open(url.appendingPathComponent("retry/test.mp4"), save: true)!
    let count = try await cache.advance(retry["id"]!)
    precondition(count == 3 * 262144)
    if case .success = await pending.result { fatalError("cancelled save completed") }
    await cache.close(retry["id"]!)
    let first = try await cache.open(url, save: false)!
    let player = URL(string: first["uri"]!)!
    func read(_ offset: Int) async throws {
      var req = URLRequest(url: player)
      req.setValue("bytes=\(offset)-\(offset+1023)", forHTTPHeaderField: "Range")
      let (data, result) = try await URLSession.shared.data(for: req)
      precondition((result as? HTTPURLResponse)?.statusCode == 206 && data.count == 1024)
    }
    try await read(0)
    let save = try await cache.open(url, save: true)!
    precondition(save["bytes"] == "262144")
    async let a = cache.advance(save["id"]!)
    try await read(262144)
    let written = try await a
    precondition(written >= 1_048_576)
    await cache.close(save["id"]!)
    try await read(4_194_304)
    let resumed = try await cache.open(url, save: true)!
    precondition(Int(resumed["bytes"]!)! == written + 262144)
    _ = try await URLSession.shared.data(from: url.appendingPathComponent("swap"))
    do {
      _ = try await cache.advance(resumed["id"]!)
      fatalError("mixed revisions")
    } catch { print("refused mixed revision") }
    let replaced = try await cache.open(url, save: true)!
    precondition(replaced["bytes"] == "0" && replaced["uri"] != resumed["uri"])
    let data = try Data(contentsOf: URL(fileURLWithPath: "sample.mp4"))
    while try await cache.advance(replaced["id"]!) < data.count {}
    let actual = try Data(contentsOf: URL(string: replaced["uri"]!)!)
    precondition(actual == data)
    await cache.closeAll()
    print("shared in-flight request, cancel, seek, resume, replace passed")
  }
}
