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
    print("PASS bulk delete selects exact Unicode range and posts one Backspace; mismatch blocks deletion")
    print("PASS input parser: rejected malformed events; retained input state; permission loss distinct")
  }
}
