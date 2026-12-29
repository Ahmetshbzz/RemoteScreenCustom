// Loopback-only test executable. Feed synthetic video and a private NSTextView.
// Never post keyboard events to the system or access the real display.
import AppKit

// Only the OS observation is replaced. Production focus guards, timers,
// retry limits, selection math and receipt handling still run.
@MainActor private struct TestDestination: PasteDestination {
  let field: NSTextView
  let before: CFRange?
  let priorCount: Int
  func isCurrent() -> Bool { true }
  func inspect(_ expected: String) -> PasteReceipt {
    let end = field.selectedRange()
    if expected == "unreadable-result" { return .mismatch }
    guard let before, let span = insertedSpan(before: before,
      after: expected == "late-caret" ? before : CFRange(location: end.location, length: end.length),
      expected: expected, priorCount: priorCount, currentCount: field.string.utf16.count)
    else { return .mismatch }
    let value = (field.string as NSString).substring(with: NSRange(location: span.location, length: span.length))
    return value == expected ? .verified : .mismatch
  }
}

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
    // A Mac application outlives the capture helper across a socket replacement.
    let carry = FileManager.default.fileExists(atPath: dir.appendingPathComponent("keyboard-resume").path)
    let previous = carry ? try? Data(contentsOf: output).split(separator: 10).last : nil
    if previous == nil { try Data().write(to: output) }
    let log = try FileHandle(forWritingTo: output)
    defer { try? log.close() }
    try log.seekToEnd()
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
    if let previous, let row = try JSONSerialization.jsonObject(with: previous) as? [String: Any],
      let text = row["value"] as? String {
      field.string = text
      field.setSelectedRange(NSRange(location: text.utf16.count, length: 0))
    }
    field.isAutomaticTextReplacementEnabled = false
    field.isAutomaticSpellingCorrectionEnabled = false
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    if FileManager.default.fileExists(atPath: dir.appendingPathComponent("ordered-paste").path) {
      reportEvent(["boardPasteSupported": true])
    }
    var deliveries = 0
    var returns = 0
    var firstEvent: Double?
    var ignoreTyping = false, hasRange = true
    let input = Input(permissions: { true }, selectRange: { expected, offset in
      // Simulate an app whose text has changed outside the editor.
      if expected == "mismatch" { return .changed }
      let prior = field.selectedRange()
      // Highlight immediately, publish the new range after stale AX reads.
      var staleReads = 0
      return await selectMatchingRange(pid: 123, length: expected.utf16.count, endOffset: offset,
        current: { true }, selection: {
          let range = staleReads > 0 ? prior : field.selectedRange()
          if staleReads > 0 { staleReads -= 1 }
          return CFRange(location: range.location, length: range.length)
        }, match: { range in
          let span = NSRange(location: range.location, length: range.length)
          return NSMaxRange(span) <= field.string.utf16.count &&
            (field.string as NSString).substring(with: span) == expected ? .match : .mismatch
        }, select: { range in
          field.setSelectedRange(NSRange(location: range.location, length: range.length))
          if expected == "jdjd jdjdj" { staleReads = 4 }
          if expected == "geç seçim" { staleReads = 7 }
          return true
        })
    }, pasteDestination: {
      let start = field.selectedRange()
      return TestDestination(field: field, before: hasRange ?
        CFRange(location: start.location, length: start.length) : nil, priorCount: field.string.utf16.count)
    }, pasteboard: { board }, releaseModifiers: {}, postEditEvent: { event, _ in
      if ignoreTyping { return }
      if event.type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == 36 {
        returns += 1
      }
      if firstEvent == nil { firstEvent = Date().timeIntervalSince1970 * 1000 }
      if event.type == .keyDown, event.flags.contains(.maskCommand),
        event.getIntegerValueField(.keyboardEventKeycode) == 9 {
        deliveries += 1
        if board.string(forType: .string)?.hasPrefix("ignore-paste") != true {
          _ = field.readSelection(from: board)
        }
      } else if event.type == .keyDown, let key = NSEvent(cgEvent: event) { field.keyDown(with: key) }
    })
    try await CommandReader().consume { line in
      let received = Date().timeIntervalSince1970 * 1000
      guard let message = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
            message["action"] as? String == "input", let kind = message["kind"] as? String,
            ["text", "edit", "key", "boardPaste", "finishDelete"].contains(kind) else { return }
      firstEvent = nil
      ignoreTyping = message["text"] as? String == "ignored-typing"
      hasRange = message["text"] as? String != "no-range"
      _ = await input.receive(line)
      let applied = Date().timeIntervalSince1970 * 1000
      let row: [String: Any] = ["returns": returns, "deliveries": deliveries, "received": received, "event": firstEvent ?? applied, "applied": applied, "value": field.string]
      try log.write(contentsOf: JSONSerialization.data(withJSONObject: row) + Data([10]))
    }
  }
}
