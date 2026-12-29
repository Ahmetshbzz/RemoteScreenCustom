import AppKit
import ApplicationServices

// The recovery closure belongs only to this helper and validates the original
// field and range again. It never changes a selection or posts a key.
typealias CheckSelection = @MainActor () -> Bool
enum TextSelectionResult {
  case selected(pid_t), unavailable, changed
  case pending(pid_t, CheckSelection)
}

func rangeBeforeCaret(_ caret: CFRange, length: Int, endOffset: Int = 0) -> CFRange? {
  let (end, overflow) = caret.location.addingReportingOverflow(endOffset)
  guard length > 0, caret.length == 0, caret.location >= 0, !overflow, end >= length else { return nil }
  return CFRange(location: end - length, length: length)
}

enum RangeMatch { case match, unavailable, mismatch }

// Web editors sometimes publish the new AX selection several frames after
// accepting the write. Wait in input order without blocking the main actor.
// Only observations are retried. A changed field or a different selection
// must never turn into a sequence of blind Backspaces.
@MainActor func selectMatchingRange(
  pid: pid_t, length: Int, endOffset: Int,
  current: @escaping @MainActor () -> Bool,
  selection: @escaping @MainActor () -> CFRange?,
  match: @escaping @MainActor (CFRange) -> RangeMatch,
  select: (CFRange) -> Bool
) async -> TextSelectionResult {
  func same(_ a: CFRange?, _ b: CFRange) -> Bool {
    a?.location == b.location && a?.length == b.length
  }
  let deadline = now() + 0.55
  for delay in [0, 8, 16, 32, 64] {
    if delay > 0 { try? await Task.sleep(for: .milliseconds(delay)) }
    guard !Task.isCancelled, now() < deadline, current() else { return .changed }
    guard let caret = selection(), caret.location >= 0 else { continue }
    let range: CFRange
    if caret.length != 0 {
      // A selection can already exist in the editor. Never extend or move it.
      guard caret.length == length, endOffset == 0 else { return .changed }
      range = caret
    } else if let span = rangeBeforeCaret(caret, length: length, endOffset: endOffset) {
      range = span
    } else { continue }
    switch match(range) {
    case .unavailable: return caret.length == 0 && current() ? .unavailable : .changed
    case .mismatch: continue
    case .match: break
    }
    guard current(), same(selection(), caret) else { return .changed }
    if caret.length > 0 { return .selected(pid) }
    guard select(range) else { return .changed }
    let confirmed: CheckSelection = {
      current() && same(selection(), range) && match(range) == .match
        && same(selection(), range) && current()
    }
    for wait in [0, 8, 16, 32, 64, 96, 128] {
      if wait > 0 { try? await Task.sleep(for: .milliseconds(wait)) }
      guard !Task.isCancelled, current() else { return .changed }
      if let observed = selection() {
        if same(observed, range) {
          if confirmed() { return .selected(pid) }
        } else if !same(observed, caret) {
          // A web view can briefly collapse to either end of the new
          // selection before exposing the full range. Never act on that.
          guard observed.length == 0,
                observed.location == range.location || observed.location == range.location + range.length
          else { return .changed }
        }
      }
      if now() >= deadline { break }
    }
    return .pending(pid, confirmed)
  }
  return .changed
}

@MainActor func selectTextBeforeCaret(_ expected: String, endOffset: Int) async -> TextSelectionResult {
  guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else { return .changed }
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.1)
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
  AXUIElementSetMessagingTimeout(field, 0.075)
  for attribute in [kAXRoleAttribute, kAXSubroleAttribute] {
    var role: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(field, attribute as CFString, &role)
    guard (status == .success || status == .attributeUnsupported || status == .noValue),
          role as? String != "AXSecureTextField" else { return .changed }
  }
  let attribute = kAXSelectedTextRangeAttribute as CFString
  var settable = DarwinBoolean(false)
  let support = AXUIElementIsAttributeSettable(field, attribute, &settable)
  if support == .attributeUnsupported || support == .notImplemented || (support == .success && !settable.boolValue) {
    return sameField() ? .unavailable : .changed
  }
  guard support == .success else { return .changed }
  return await selectMatchingRange(pid: pid, length: expected.utf16.count, endOffset: endOffset,
    current: sameField, selection: {
      var value: CFTypeRef?
      guard AXUIElementCopyAttributeValue(field, attribute, &value) == .success,
            let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
      var range = CFRange()
      return AXValueGetValue(value as! AXValue, .cfRange, &range) ? range : nil
    }, match: { span in
      var range = span
      guard let argument = AXValueCreate(.cfRange, &range) else { return .mismatch }
      var found: CFTypeRef?
      let read = AXUIElementCopyParameterizedAttributeValue(field,
        kAXStringForRangeParameterizedAttribute as CFString, argument, &found)
      if read == .parameterizedAttributeUnsupported || read == .notImplemented { return .unavailable }
      return read == .success && found as? String == expected ? .match : .mismatch
    }, select: { span in
      var range = span
      guard let argument = AXValueCreate(.cfRange, &range) else { return false }
      let result = AXUIElementSetAttributeValue(field, attribute, argument)
      // A timed-out AX write may already have taken effect.
      return result == .success || result == .cannotComplete
    })
}
