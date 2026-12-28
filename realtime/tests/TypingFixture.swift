// Loopback-only test executable. Feed synthetic video and a private NSTextView.
// Never post keyboard events to the system or access the real display.
import AppKit

@main struct TypingFixture {
  @MainActor static func main() async throws {
    _ = NSApplication.shared
    let dir = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
    let packet = try Data(contentsOf: dir.appendingPathComponent("synthetic.packet"))
    let output = dir.appendingPathComponent("typing.jsonl")
    try Data().write(to: output)
    let log = try FileHandle(forWritingTo: output)
    defer { try? log.close() }
    let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "fixture.frames"))
    timer.schedule(deadline: .now(), repeating: .milliseconds(100))
    let start = ProcessInfo.processInfo.systemUptime
    timer.setEventHandler {
      var frame = packet
      var pts = UInt32((ProcessInfo.processInfo.systemUptime - start) * 1_000_000).bigEndian
      withUnsafeBytes(of: &pts) { frame.replaceSubrange(16..<20, with: $0) }
      FileHandle.standardOutput.write(frame)
    }
    timer.resume()
    defer { timer.cancel() }
    let field = NSTextView(frame: NSRect(x: 0, y: 0, width: 620, height: 160))
    field.isAutomaticTextReplacementEnabled = false
    field.isAutomaticSpellingCorrectionEnabled = false
    let keyboard = Keyboard()
    try await CommandReader().consume { line in
      let received = Date().timeIntervalSince1970 * 1000
      guard let message = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
            message["action"] as? String == "input", message["kind"] as? String == "text",
            let text = message["text"] as? String else { return }
      var firstEvent: Double?
      keyboard.events(for: text) { event in
        if firstEvent == nil { firstEvent = Date().timeIntervalSince1970 * 1000 }
        if event.type == .keyDown, let key = NSEvent(cgEvent: event) { field.keyDown(with: key) }
      }
      let applied = Date().timeIntervalSince1970 * 1000
      let row: [String: Any] = ["received": received, "event": firstEvent ?? applied, "applied": applied, "value": field.string]
      try log.write(contentsOf: JSONSerialization.data(withJSONObject: row) + Data([10]))
    }
  }
}
