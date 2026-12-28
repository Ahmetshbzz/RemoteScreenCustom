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
    var firstEvent: Double?
    let input = Input(permissions: { true }, selectRange: { expected, offset in
      // Simulate an app whose text has changed outside the editor.
      if expected == "mismatch" { return .changed }
      let caret = field.selectedRange()
      guard let range = rangeBeforeCaret(CFRange(location: caret.location, length: caret.length),
          length: expected.utf16.count, endOffset: offset) else { return .changed }
      let span = NSRange(location: range.location, length: range.length)
      guard NSMaxRange(span) <= field.string.utf16.count,
            (field.string as NSString).substring(with: span) == expected else { return .changed }
      field.setSelectedRange(span)
      return .selected(123)
    }, releaseModifiers: {}, postEditEvent: { event, _ in
      if firstEvent == nil { firstEvent = Date().timeIntervalSince1970 * 1000 }
      if event.type == .keyDown, let key = NSEvent(cgEvent: event) { field.keyDown(with: key) }
    })
    try await CommandReader().consume { line in
      let received = Date().timeIntervalSince1970 * 1000
      guard let message = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
            message["action"] as? String == "input", let kind = message["kind"] as? String,
            ["text", "edit", "key"].contains(kind) else { return }
      firstEvent = nil
      _ = input.receive(line)
      let applied = Date().timeIntervalSince1970 * 1000
      let row: [String: Any] = ["received": received, "event": firstEvent ?? applied, "applied": applied, "value": field.string]
      try log.write(contentsOf: JSONSerialization.data(withJSONObject: row) + Data([10]))
    }
  }
}
