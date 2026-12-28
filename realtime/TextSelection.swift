import AppKit
import ApplicationServices

enum TextSelectionResult { case selected(pid_t), unavailable, changed }

func rangeBeforeCaret(_ caret: CFRange, length: Int, endOffset: Int = 0) -> CFRange? {
  let (end, overflow) = caret.location.addingReportingOverflow(endOffset)
  guard length > 0, caret.length == 0, caret.location >= 0, !overflow, end >= length else { return nil }
  return CFRange(location: end - length, length: length)
}

// Use a single native deletion only after selecting the exact tracked text.
// Keep the keyboard path for terminals and controls without AX range support.
@MainActor func selectTextBeforeCaret(_ expected: String, endOffset: Int) -> TextSelectionResult {
  guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else { return .changed }
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.15)
  func focused() -> AXUIElement? {
    var item: CFTypeRef?
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
          AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &item) == .success,
          let item, CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
    return (item as! AXUIElement)
  }
  guard let field = focused() else {
    return NSWorkspace.shared.frontmostApplication?.processIdentifier == pid ? .unavailable : .changed
  }
  func sameField() -> Bool { focused().map { CFEqual($0, field) } ?? false }
  AXUIElementSetMessagingTimeout(field, 0.1)
  var subrole: CFTypeRef?
  AXUIElementCopyAttributeValue(field, kAXSubroleAttribute as CFString, &subrole)
  guard subrole as? String != "AXSecureTextField" else { return .changed }
  let attribute = kAXSelectedTextRangeAttribute as CFString
  var settable = DarwinBoolean(false)
  let support = AXUIElementIsAttributeSettable(field, attribute, &settable)
  if support == .attributeUnsupported || support == .notImplemented || (support == .success && !settable.boolValue) {
    return sameField() ? .unavailable : .changed
  }
  guard support == .success else { return .changed }

  func selection() -> CFRange? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(field, attribute, &value) == .success,
          let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var range = CFRange()
    return AXValueGetValue(value as! AXValue, .cfRange, &range) ? range : nil
  }
  // Posted keys and AX updates in the target process are asynchronous. Retry
  // only reads on the same field. Never replay a selection or deletion.
  let deadline = now() + 0.045
  for delay in [0.0, 0.008, 0.016] {
    if delay > 0 {
      guard now() + delay <= deadline else { break }
      Thread.sleep(forTimeInterval: delay)
      guard sameField() else { return .changed }
    }
    guard let caret = selection(), caret.length == 0 else { return .changed }
    guard var range = rangeBeforeCaret(caret, length: expected.utf16.count, endOffset: endOffset),
          let argument = AXValueCreate(.cfRange, &range) else { continue }
    var found: CFTypeRef?
    let read = AXUIElementCopyParameterizedAttributeValue(field,
      kAXStringForRangeParameterizedAttribute as CFString, argument, &found)
    if read == .parameterizedAttributeUnsupported || read == .notImplemented {
      return sameField() ? .unavailable : .changed
    }
    guard read == .success, let text = found as? String, text == expected else { continue }
    guard sameField(), let current = selection(), current.location == caret.location, current.length == 0
    else { return .changed }
    let result = AXUIElementSetAttributeValue(field, attribute, argument)
    guard result == .success, let selected = selection(),
          selected.location == range.location, selected.length == range.length, sameField()
    else { return .changed }
    return .selected(pid)
  }
  return .changed
}
