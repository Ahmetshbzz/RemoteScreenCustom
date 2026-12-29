// Loopback-only test executable. Feed synthetic video and a private NSTextView.
// Never post keyboard events to the system or access the real display.
import AppKit

@main struct TypingFixture {
  // The Rust clipboard handler starts a new helper. Keep its board and editor
  // private too, and record the field separately from the HTTP response.
  @MainActor static func paste(_ dir: URL) throws {
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let field = NSTextView(frame: NSRect(x: 0, y: 0, width: 620, height: 160))
    let incoming = FileHandle.standardInput.readDataToEndOfFile()
    let sample = String(decoding: incoming, as: UTF8.self)
    var deliveries = 0
    let revision = pasteIntoFrontmost(incoming, board: board, frontmost: { 123 }) { _, events in
      for event in events where event.type == .keyDown && event.flags.contains(.maskCommand)
        && event.getIntegerValueField(.keyboardEventKeycode) == 9 {
        deliveries += 1
        if !sample.hasPrefix("ignore-paste\n") { _ = field.readSelection(from: board) }
      }
    }
    guard let revision else { exit(1) }
    let after = CFRange(location: field.selectedRange().location, length: field.selectedRange().length)
    let span = insertedSpan(before: CFRange(location: 0, length: 0), after: after, expected: sample)
    let verified = span != nil && field.string == sample
    let row: [String: Any] = ["deliveries": deliveries, "value": field.string]
    try JSONSerialization.data(withJSONObject: row).write(to: dir.appendingPathComponent("paste.json"))
    let status = verified ? "verified" : "unverified"
    FileHandle.standardOutput.write(Data("\(revision)\n\(status)".utf8))
  }

  @MainActor static func main() async throws {
    _ = NSApplication.shared
    let dir = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
    if CommandLine.arguments.count > 1 {
      guard CommandLine.arguments[1] == "--paste" else { exit(1) }
      try paste(dir)
      return
    }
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
