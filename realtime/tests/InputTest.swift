import AppKit

// No real key / mouse events: an invalid command and dragMove without a
// held mouse button exercise the helper's actual parser and validation.
@main struct InputTest {
  @MainActor static func main() async {
    func check(_ condition: Bool) { precondition(condition) }
    var permitted = true
    let input = Input(permissions: { permitted })
    for line in [
      "{", "[]", "{}", "{\"action\":\"input\",\"kind\":\"key\",\"key\":\"invalid\"}",
      "{\"action\":\"input\",\"kind\":\"dragEnd\",\"x\":2,\"y\":0}",
      "{\"action\":\"input\",\"kind\":\"dragMove\",\"x\":0.5,\"y\":0.5,\"latencyProbe\":1}",
      "{\"action\":\"input\",\"kind\":\"tap\",\"x\":0.5,\"y\":0.5,\"latencyProbe\":true}",
      "{\"action\":\"input\",\"kind\":\"tap\",\"x\":0.5,\"y\":0.5,\"latencyProbe\":-1}"
    ] {
      check(await input.receive(line) == .rejected)
    }
    let valid = "{\"action\":\"input\",\"kind\":\"dragMove\",\"x\":0.5,\"y\":0.5}"
    check(await input.receive(valid) == .accepted)
    permitted = false
    check(await input.receive(valid) == .permissionLost)
    permitted = true
    check(await input.receive(valid) == .accepted)
    let text = "https://example.invalid/İ😀"
    let utf16 = text.utf16.count
    let range = rangeBeforeCaret(CFRange(location: 12 + utf16, length: 0), length: utf16)
    precondition(range?.location == 12 && range?.length == utf16)
    precondition(rangeBeforeCaret(CFRange(location: 2, length: 0), length: utf16) == nil)
    precondition(rangeBeforeCaret(CFRange(location: 12 + utf16 + 2, length: 0), length: utf16, endOffset: -2)?.location == 12)
    precondition(rangeBeforeCaret(CFRange(location: 12, length: 0), length: utf16, endOffset: utf16)?.location == 12)
    precondition(rangeBeforeCaret(CFRange(location: Int.max, length: 0), length: 5, endOffset: 2) == nil)
    _ = NSApplication.shared
    let field = NSTextView(frame: NSRect(x: 0, y: 0, width: 500, height: 60))
    let prefix = "önceki taslak "
    field.string = prefix + text
    var selection: TextSelectionResult = .selected(123)
    var posted = [(CGEventType, pid_t?)]()
    let bulk = Input(permissions: { true }, selectRange: { expected, offset in
      precondition(expected == text && (offset == 0 || offset == -2))
      if case .selected = selection {
        field.setSelectedRange(NSRange(location: prefix.utf16.count, length: utf16))
      }
      return selection
    }, releaseModifiers: {}, postEditEvent: { event, pid in
      precondition(event.getIntegerValueField(.keyboardEventKeycode) == 51)
      posted.append((event.type, pid))
      if pid != nil && event.type == .keyDown, let key = NSEvent(cgEvent: event) {
        field.keyDown(with: key)
      }
    })
    for control in ["x\n", "\r", "\t", "\u{3}", "\u{85}", "\u{2028}", "\u{2029}"] {
      for kind in ["text", "edit"] {
        let unsafe: [String: Any] = ["action":"input", "kind":kind, "move":0, "erase":1, "text":control]
        let line = String(decoding: try! JSONSerialization.data(withJSONObject: unsafe), as: UTF8.self)
        check(await bulk.receive(line) == .rejected && posted.isEmpty)
      }
    }
    let data = try! JSONSerialization.data(withJSONObject: [
      "action":"input", "kind":"edit", "move":0, "erase":text.count, "text":"", "expected":text
    ])
    let edit = String(decoding: data, as: UTF8.self)
    check(await bulk.receive(edit) == .accepted)
    precondition(posted.map(\.0) == [.keyDown, .keyUp] && posted.allSatisfy { $0.1 == 123 })
    precondition(field.string == prefix)
    posted.removeAll()
    selection = .changed
    check(await bulk.receive(edit) == .textChanged && posted.isEmpty)
    var replies = [[String: Any]]()
    var request = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
    request["editID"] = 123
    request["move"] = -1
    request["endOffset"] = -2
    let tagged = String(decoding: try! JSONSerialization.data(withJSONObject: request), as: UTF8.self)
    check(await bulk.receive(tagged) { replies.append($0) } == .textChanged)
    precondition(replies.count == 1 && replies.last?["editAck"] as? Int == 123 && replies.last?["accepted"] as? Bool == false)
    precondition(posted.isEmpty)
    selection = .selected(123)
    field.string = prefix + text + "😀"
    check(await bulk.receive(tagged) { replies.append($0) } == .accepted)
    precondition(replies.count == 2 && replies.last?["accepted"] as? Bool == true)
    precondition(field.string == prefix + "😀" && posted.count == 2)
    posted.removeAll()
    selection = .unavailable
    check(await bulk.receive(edit) == .accepted && posted.count == 2 * text.count)
    posted.removeAll()
    // A delayed editor can report the old caret, then a collapsed range at
    // the other end, then the expected selection. Select exactly once.
    let origin = CFRange(location: 10, length: 0)
    let span = CFRange(location: 0, length: 10)
    var writes = 0, reads = 0
    let late = await selectMatchingRange(pid: 123, length: 10, endOffset: 0,
      current: { true }, selection: {
        guard writes > 0 else { return origin }
        reads += 1
        if reads == 1 { return origin }
        if reads == 2 { return CFRange(location: 0, length: 0) }
        return span
      }, match: { _ in .match }, select: { _ in writes += 1; return true })
    guard case .selected(123) = late else { fatalError("late selection lost") }
    precondition(writes == 1)
    let existing = await selectMatchingRange(pid: 123, length: 10, endOffset: 0,
      current: { true }, selection: { span }, match: { _ in .match },
      select: { _ in fatalError("must not re-select") })
    guard case .selected(123) = existing else { fatalError("matching selection rejected") }
    var focused = true
    let moved = await selectMatchingRange(pid: 123, length: 10, endOffset: 0,
      current: { focused }, selection: { origin }, match: { _ in .match },
      select: { _ in focused = false; return true })
    guard case .changed = moved else { fatalError("wrong field accepted") }
    var unchanged = true
    var reported = origin
    let unresolved = await selectMatchingRange(pid: 123, length: 10, endOffset: 0,
      current: { focused }, selection: { reported }, match: { _ in unchanged ? .match : .mismatch },
      select: { _ in true })
    guard case .changed = unresolved else { fatalError("unfocused range accepted") }
    focused = true
    let waiting = await selectMatchingRange(pid: 123, length: 10, endOffset: 0,
      current: { focused }, selection: { reported }, match: { _ in unchanged ? .match : .mismatch },
      select: { _ in true })
    guard case .pending(_, let matches) = waiting else { fatalError("expected pending range") }
    precondition(!matches())
    reported = span
    precondition(matches())
    unchanged = false
    precondition(!matches())
    unchanged = true
    focused = false
    precondition(!matches())
    // A failed explicit completion is consumed even if focus later returns.
    selection = waiting
    let finish = #"{"action":"input","kind":"finishDelete","editID":124,"previousID":123}"#
    check(await bulk.receive(tagged) { replies.append($0) } == .textChanged)
    precondition(replies.last?["canFinishDelete"] as? Bool == true)
    check(await bulk.receive(finish) { replies.append($0) } == .textChanged)
    focused = true
    check(await bulk.receive(finish) { replies.append($0) } == .textChanged)
    precondition(posted.isEmpty)
    check(await bulk.receive(tagged) { replies.append($0) } == .textChanged)
    bulk.release()
    check(await bulk.receive(finish) { replies.append($0) } == .textChanged)
    precondition(posted.isEmpty)
    check(await bulk.receive(tagged) { replies.append($0) } == .textChanged)
    check(await bulk.receive(finish) { replies.append($0) } == .accepted)
    check(await bulk.receive(finish) { replies.append($0) } == .textChanged)
    precondition(posted.count == 2)
    print("PASS late AX selection, unchanged exact span, focus loss, release and single-use completion")
    print("PASS bulk delete selects exact Unicode range and posts one Backspace; mismatch blocks deletion")
    print("PASS input parser: rejected malformed events; retained input state; permission loss distinct")
  }
}
