import AppKit

// No real key / mouse events: an invalid command and dragMove without a
// held mouse button exercise the helper's actual parser and validation.
@main struct InputTest {
  @MainActor static func main() {
    var permitted = true
    let input = Input(permissions: { permitted })
    for line in [
      "{", "[]", "{}", "{\"action\":\"input\",\"kind\":\"key\",\"key\":\"invalid\"}",
      "{\"action\":\"input\",\"kind\":\"dragEnd\",\"x\":2,\"y\":0}",
      "{\"action\":\"input\",\"kind\":\"dragMove\",\"x\":0.5,\"y\":0.5,\"latencyProbe\":1}",
      "{\"action\":\"input\",\"kind\":\"tap\",\"x\":0.5,\"y\":0.5,\"latencyProbe\":true}",
      "{\"action\":\"input\",\"kind\":\"tap\",\"x\":0.5,\"y\":0.5,\"latencyProbe\":-1}"
    ] {
      precondition(input.receive(line) == .rejected)
    }
    let valid = "{\"action\":\"input\",\"kind\":\"dragMove\",\"x\":0.5,\"y\":0.5}"
    precondition(input.receive(valid) == .accepted)
    permitted = false
    precondition(input.receive(valid) == .permissionLost)
    permitted = true
    precondition(input.receive(valid) == .accepted)
    let text = "https://example.invalid/İ😀"
    let utf16 = text.utf16.count
    let range = rangeBeforeCaret(CFRange(location: 12 + utf16, length: 0), length: utf16)
    precondition(range?.location == 12 && range?.length == utf16)
    precondition(rangeBeforeCaret(CFRange(location: 2, length: 0), length: utf16) == nil)
    _ = NSApplication.shared
    let field = NSTextView(frame: NSRect(x: 0, y: 0, width: 500, height: 60))
    let prefix = "önceki taslak "
    field.string = prefix + text
    var selection: TextSelectionResult = .selected(123)
    var posted = [(CGEventType, pid_t?)]()
    let bulk = Input(permissions: { true }, selectRange: { expected in
      precondition(expected == text)
      if case .selected = selection {
        field.setSelectedRange(NSRange(location: prefix.utf16.count, length: utf16))
      }
      return selection
    }, postEditEvent: { event, pid in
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
    precondition(bulk.receive(edit) == .accepted)
    precondition(posted.map(\.0) == [.keyDown, .keyUp] && posted.allSatisfy { $0.1 == 123 })
    precondition(field.string == prefix)
    posted.removeAll()
    selection = .changed
    precondition(bulk.receive(edit) == .textChanged && posted.isEmpty)
    selection = .unavailable
    precondition(bulk.receive(edit) == .accepted && posted.count == 2 * text.count)
    print("PASS bulk delete selects exact Unicode range and posts one Backspace; mismatch blocks deletion")
    print("PASS input parser: rejected malformed events; retained input state; permission loss distinct")
  }
}
