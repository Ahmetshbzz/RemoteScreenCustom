import AppKit
import ApplicationServices

@MainActor func offersPlainText(_ board: NSPasteboard) -> Bool {
  let sensitive = ["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType"]
  let types = board.types ?? []
  return types.contains(.string) && !types.contains(where: { sensitive.contains($0.rawValue) })
}

@MainActor func readPlainText(_ board: NSPasteboard, revision: Int? = nil) -> Data? {
  let before = board.changeCount
  guard revision == nil || before == revision, offersPlainText(board),
    let value = board.string(forType: .string), (1...16384).contains(value.utf8.count),
    board.changeCount == before
  else { return nil }
  return Data(value.utf8)
}

@MainActor func writePlainText(_ data: Data, to board: NSPasteboard) -> Bool {
  guard (1...16384).contains(data.count), let value = String(data: data, encoding: .utf8)
  else { return false }
  board.clearContents()
  return board.setString(value, forType: .string)
}

// This helper runs only on explicit, authenticated clipboard requests.
@MainActor func transferClipboard(_ operation: String) -> Bool {
  guard CGPreflightScreenCaptureAccess(), AXIsProcessTrusted() else { return false }
  let board = NSPasteboard.general
  if operation == "--copy" || operation == "--selection" {
    var revision = board.changeCount
    if operation == "--selection" {
      guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier,
        shortcut("copy")
      else { return false }
      // Never return the old clipboard when the app has no selected text.
      for _ in 0..<50 {
        Thread.sleep(forTimeInterval: 0.02)
        if board.changeCount != revision && offersPlainText(board) { break }
      }
      guard board.changeCount != revision,
        NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
      else { return false }
      revision = board.changeCount
    } else if let requested = CommandLine.arguments.dropFirst(2).first {
      guard Int(requested) == revision else { return false }
    }
    guard let data = readPlainText(board, revision: revision) else { return false }
    FileHandle.standardOutput.write(Data("\(revision)\n".utf8) + data)
    return true
  }
  let incoming = FileHandle.standardInput.readDataToEndOfFile()
  guard operation == "--paste", let target = PasteTarget(timeout: 0.08),
    let revision = pasteIntoFrontmost(incoming, board: board,
      frontmost: { target.isCurrent() ? target.pid : nil },
      deliver: { _, events in
        // Use the same complete HID shortcut as the working desktop keyboard.
        // A flag-only V posted directly to a PID can be ignored by editors.
        for event in events { event.post(tap: .cghidEventTap) }
        releaseStuckModifiers()
      })
  else { return false }
  let verified = target.confirm(String(decoding: incoming, as: UTF8.self))
  let status = verified ? "verified" : "unverified"
  FileHandle.standardOutput.write(Data("\(revision)\n\(status)".utf8))
  return true
}

enum PasteReceipt: String { case verified, unavailable, mismatch }

@MainActor protocol PasteDestination {
  var before: CFRange? { get }
  func isCurrent() -> Bool
  func inspect(_ expected: String) -> PasteReceipt
}

@MainActor func focusedPasteDestination() -> (any PasteDestination)? {
  PasteTarget(timeout: 0.035)
}

// The browser holds dependent edits until this result. Never block the main
// actor between observations, never post a second paste, and never send text
// or selection coordinates back to the browser.
@MainActor func deliverInlinePaste(
  _ text: String, target: (any PasteDestination)?, send: () -> Void,
  reply: @escaping @MainActor (PasteReceipt) -> Void
) {
  guard let target, target.isCurrent() else {
    reply(.mismatch)
    return
  }
  send()
  guard target.before != nil else { reply(.unavailable); return }
  Task { @MainActor in
    let deadline = ProcessInfo.processInfo.systemUptime + 1.35
    for delay in [8, 16, 32, 64, 96, 128, 180, 240, 300] {
      if ProcessInfo.processInfo.systemUptime + Double(delay) / 1000 > deadline { break }
      try? await Task.sleep(for: .milliseconds(delay))
      guard target.isCurrent() else { reply(.mismatch); return }
      switch target.inspect(text) {
      case .verified: reply(.verified); return
      case .unavailable: reply(.unavailable); return
      case .mismatch: continue // AX can trail the key events.
      }
    }
    reply(.mismatch)
  }
}

// AX is used only for the exact pasted span in the original non-secure field.
// Do not read the whole document, send its content back, or replay an uncertain paste.
@MainActor private struct PasteTarget: PasteDestination {
  let pid: pid_t
  let app: AXUIElement
  let field: AXUIElement?
  let before: CFRange?
  let priorCount: Int?

  private static func count(_ field: AXUIElement) -> Int? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(field, kAXNumberOfCharactersAttribute as CFString, &value) == .success,
      let count = value as? Int, count >= 0 else { return nil }
    return count
  }

  private static func focused(_ app: AXUIElement) -> AXUIElement? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &value) == .success,
      let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
  }

  private static func selection(_ field: AXUIElement) -> CFRange? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(field, kAXSelectedTextRangeAttribute as CFString, &value) == .success,
      let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var range = CFRange()
    guard AXValueGetValue(value as! AXValue, .cfRange, &range), range.location >= 0 else { return nil }
    return range
  }

  init?(timeout: Float) {
    guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else { return nil }
    self.pid = pid
    let app = AXUIElementCreateApplication(pid)
    self.app = app
    AXUIElementSetMessagingTimeout(app, timeout)
    let field = Self.focused(app)
    self.field = field
    if let field {
      AXUIElementSetMessagingTimeout(field, timeout)
      var role: CFTypeRef?
      let readable = AXUIElementCopyAttributeValue(field, kAXRoleAttribute as CFString, &role) == .success
        && role as? String != "AXSecureTextField"
      var subrole: CFTypeRef?
      let status = AXUIElementCopyAttributeValue(field, kAXSubroleAttribute as CFString, &subrole)
      let safe = readable && (status == .success || status == .attributeUnsupported || status == .noValue)
        && subrole as? String != "AXSecureTextField"
      before = safe ? Self.selection(field) : nil
    } else { before = nil }
    priorCount = before?.length == 0 ? field.flatMap(Self.count) : nil
  }

  func isCurrent() -> Bool {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
    guard let field else { return true }
    return Self.focused(app).map { CFEqual($0, field) } ?? false
  }

  func inspect(_ expected: String) -> PasteReceipt {
    guard let field, let before else { return .unavailable }
    guard let after = Self.selection(field) else { return .mismatch }
    let normal = after.location >= before.location && after.location - before.location == expected.utf16.count
    guard var span = insertedSpan(before: before, after: after, expected: expected,
        priorCount: priorCount, currentCount: normal ? nil : Self.count(field)),
      let range = AXValueCreate(.cfRange, &span) else { return .mismatch }
    var value: CFTypeRef?
    let status = AXUIElementCopyParameterizedAttributeValue(field,
      kAXStringForRangeParameterizedAttribute as CFString, range, &value)
    let actual: String?
    if status == .success, let text = value as? String {
      actual = text
    } else {
      // Some rich editors only implement the attributed form of this query.
      value = nil
      let fallback = AXUIElementCopyParameterizedAttributeValue(field,
        kAXAttributedStringForRangeParameterizedAttribute as CFString, range, &value)
      if (status == .parameterizedAttributeUnsupported || status == .notImplemented) &&
          (fallback == .parameterizedAttributeUnsupported || fallback == .notImplemented) {
        return .unavailable
      }
      actual = fallback == .success ? (value as? NSAttributedString)?.string : nil
    }
    return actual == expected && isCurrent() ? .verified : .mismatch
  }

  func confirm(_ text: String) -> Bool {
    guard before != nil else { return false }
    let expected = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
    let deadline = ProcessInfo.processInfo.systemUptime + 0.45
    for delay in [0.012, 0.020, 0.040, 0.075, 0.100, 0.120] {
      if ProcessInfo.processInfo.systemUptime + delay > deadline { break }
      Thread.sleep(forTimeInterval: delay)
      guard isCurrent() else { return false }
      switch inspect(expected) {
      case .verified: return true
      case .unavailable: return false
      case .mismatch: continue
      }
    }
    return false
  }
}

func insertedSpan(before: CFRange, after: CFRange, expected: String,
                  priorCount: Int? = nil, currentCount: Int? = nil) -> CFRange? {
  let count = expected.utf16.count
  guard count > 0, before.location >= 0, after.length == 0 else { return nil }
  // AX may publish the preceding keystrokes and paste in one update. Read
  // only the expected suffix, never search the document for an older copy.
  if after.location >= count {
    let start = after.location - count
    if start == before.location {
      return CFRange(location: start, length: count)
    }
    if before.length == 0, start > before.location, let priorCount, let currentCount,
       priorCount >= before.location, currentCount >= after.location,
       currentCount - priorCount == after.location - before.location {
      return CFRange(location: start, length: count)
    }
  }
  // At the original end of the document, length can update before the caret.
  // Require exactly the new extent AND an exact range read by the caller.
  guard before.length == 0, before.location == after.location, priorCount == before.location,
        let currentCount, currentCount >= count, currentCount - count == before.location else { return nil }
  return CFRange(location: before.location, length: count)
}

@MainActor func pasteIntoFrontmost(
  _ incoming: Data, board: NSPasteboard, frontmost: () -> pid_t?,
  deliver: (pid_t, [CGEvent]) -> Void
) -> Int? {
  guard let target = frontmost(), let events = shortcutEvents("paste"),
    writePlainText(incoming, to: board) else { return nil }
  let revision = board.changeCount
  // Let the click and pasteboard publication settle before sending the key.
  Thread.sleep(forTimeInterval: 0.045)
  guard readPlainText(board, revision: revision) == incoming, frontmost() == target else { return nil }
  deliver(target, events)
  return revision
}

// Posting a key with Command/Control/Shift flags can leave that modifier down.
// A stuck Control turns the next ordinary tap into a macOS right-click.
func releaseStuckModifiers() {
  let modifiers: [CGKeyCode] = [54, 55, 56, 58, 59, 60, 61, 62]
  for key in modifiers {
    let down =
      CGEventSource.keyState(.hidSystemState, key: key)
      || CGEventSource.keyState(.combinedSessionState, key: key)
    guard down,
      let up = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: false)
    else { continue }
    up.flags = []
    up.post(tap: .cghidEventTap)
  }
}

func shortcutStroke(_ action: String) -> (CGKeyCode, CGKeyCode, CGEventFlags)? {
  let keys: [String: (CGKeyCode, CGKeyCode, CGEventFlags)] = [
    "copy": (8, 55, .maskCommand), "paste": (9, 55, .maskCommand),
    "cut": (7, 55, .maskCommand), "redo": (6, 55, [.maskCommand, .maskShift]),
    "save": (1, 55, .maskCommand), "find": (3, 55, .maskCommand),
    "bold": (11, 55, .maskCommand), "italic": (34, 55, .maskCommand),
    "underline": (32, 55, .maskCommand),
    "selectAll": (0, 55, .maskCommand), "undo": (6, 55, .maskCommand),
    "back": (33, 55, .maskCommand), "forward": (30, 55, .maskCommand),
    "left": (123, 59, .maskControl), "right": (124, 59, .maskControl),
    "mission": (126, 59, .maskControl), "windows": (125, 59, .maskControl),
  ]
  return keys[action]
}

func shortcutEvents(_ action: String) -> [CGEvent]? {
  guard let (key, modifier, flags) = shortcutStroke(action) else { return nil }
  // Press and release the modifier itself. Flag-only events leave Control down,
  // and the next tap then opens a context menu.
  let source = CGEventSource(stateID: .hidSystemState)
  guard let modDown = CGEvent(keyboardEventSource: source, virtualKey: modifier, keyDown: true),
    let keyDown = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
    let keyUp = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false),
    let modUp = CGEvent(keyboardEventSource: source, virtualKey: modifier, keyDown: false)
  else { return nil }
  modDown.flags = flags
  // Physical arrow keys also carry the numeric pad and function flags.
  let keyFlags = (123...126).contains(key)
    ? flags.union([.maskNumericPad, .maskSecondaryFn]) : flags
  keyDown.flags = keyFlags
  keyUp.flags = keyFlags
  modUp.flags = []
  return [modDown, keyDown, keyUp, modUp]
}

func shortcut(_ action: String) -> Bool {
  guard let events = shortcutEvents(action) else { return false }
  for event in events {
    event.post(tap: .cghidEventTap)
  }
  releaseStuckModifiers()
  return true
}
