import Foundation

@main struct CommandReaderTest {
  @MainActor static func main() async {
    // Identical preloaded pipe contents, with pauses to exercise backpressure.
    let lines = (0..<2048).map { "\($0) " + ["ışık", "👋", "release", "edit", "suspend", "resume"][$0 % 6] }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    try! (lines.joined(separator: "\n") + "\n").write(to: file, atomically: true, encoding: .utf8)
    func reset() { precondition(freopen(file.path, "r", stdin) != nil) }
    reset()
    let start = ProcessInfo.processInfo.systemUptime
    var index = 0
    while let line = await Task.detached(priority: .userInitiated, operation: { readLine() }).value {
      precondition(line == lines[index])
      index += 1
    }
    precondition(index == lines.count)
    let old = ProcessInfo.processInfo.systemUptime - start
    reset()
    index = 0
    let begin = ProcessInfo.processInfo.systemUptime
    await CommandReader().consume { line in
      precondition(line == lines[index])
      index += 1
    }
    let elapsed = ProcessInfo.processInfo.systemUptime - begin
    precondition(index == lines.count)
    print("PASS ordered burst \(index), old \(old*1000) ms, new \(elapsed*1000) ms")
    reset()
    index = 0
    await CommandReader().consume { line in
      if index % 64 == 0 { try? await Task.sleep(for: .milliseconds(1)) }
      precondition(line == lines[index])
      index += 1
    }
    precondition(index == lines.count)
    print("PASS slow consumer drains all commands in order through EOF")
  }
}
