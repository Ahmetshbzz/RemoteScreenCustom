import AppKit
import ApplicationServices

enum TextSelectionResult { case selected(pid_t), unavailable, changed }

func rangeBeforeCaret(_ caret: CFRange, length: Int) -> CFRange? {
  guard length > 0, caret.length == 0, caret.location >= length else { return nil }
  return CFRange(location: caret.location - length, length: length)
}

// Use a single native deletion only after selecting the exact tracked text.
// Keep the keyboard path for terminals and controls without AX range support.
@MainActor func selectTextBeforeCaret(_ expected: String) -> TextSelectionResult {
  guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else { return .unavailable }
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.15)
  var item: CFTypeRef?
  guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &item) == .success,
        let item, CFGetTypeID(item) == AXUIElementGetTypeID() else { return .unavailable }
  let field = item as! AXUIElement
  var subrole: CFTypeRef?
  AXUIElementCopyAttributeValue(field, kAXSubroleAttribute as CFString, &subrole)
  guard subrole as? String != "AXSecureTextField" else { return .unavailable }
  let attribute = kAXSelectedTextRangeAttribute as CFString
  var settable = DarwinBoolean(false)
  guard AXUIElementIsAttributeSettable(field, attribute, &settable) == .success, settable.boolValue
  else { return .unavailable }

  func selection() -> CFRange? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(field, attribute, &value) == .success,
          let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var range = CFRange()
    return AXValueGetValue(value as! AXValue, .cfRange, &range) ? range : nil
  }
  guard let caret = selection() else { return .unavailable }
  guard var range = rangeBeforeCaret(caret, length: expected.utf16.count),
        let argument = AXValueCreate(.cfRange, &range) else { return .changed }
  var found: CFTypeRef?
  guard AXUIElementCopyParameterizedAttributeValue(field, kAXStringForRangeParameterizedAttribute as CFString,
    argument, &found) == .success, let text = found as? String else { return .unavailable }
  guard text == expected, NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
        let current = selection(), current.location == caret.location, current.length == 0
  else { return .changed }
  let result = AXUIElementSetAttributeValue(field, attribute, argument)
  if result == .attributeUnsupported || result == .notImplemented { return .unavailable }
  guard result == .success, let selected = selection(),
        selected.location == range.location, selected.length == range.length,
        NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return .changed }
  return .selected(pid)
}
