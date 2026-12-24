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
  guard operation == "--paste",
    let target = NSWorkspace.shared.frontmostApplication?.processIdentifier,
    writePlainText(incoming, to: board)
  else { return false }
  // Give the pasteboard server time to publish the new item before ⌘V.
  let change = NSPasteboard.general.changeCount
  Thread.sleep(forTimeInterval: 0.045)
  guard target == NSWorkspace.shared.frontmostApplication?.processIdentifier,
    change == NSPasteboard.general.changeCount
  else { return false }
  guard readPlainText(board, revision: change) == incoming else { return false }
  // Prefer insertion at the actual selection in standard editable controls.
  // Do not read the contents, and never send a second paste after success.
  guard let inserted = insertSelectedText(String(decoding: incoming, as: UTF8.self), target: target) else { return false }
  if !inserted {
    guard target == NSWorkspace.shared.frontmostApplication?.processIdentifier,
      change == board.changeCount else { return false }
    releaseStuckModifiers()
    guard shortcut("paste") else { return false }
  }
  FileHandle.standardOutput.write(Data("\(change)\n".utf8))
  return true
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

func shortcut(_ action: String) -> Bool {
  guard let (key, modifier, flags) = shortcutStroke(action) else { return false }
  // Press and release the modifier itself. Flag-only events leave Control down,
  // and the next tap then opens a context menu.
  let source = CGEventSource(stateID: .hidSystemState)
  guard let modDown = CGEvent(keyboardEventSource: source, virtualKey: modifier, keyDown: true),
    let keyDown = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
    let keyUp = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false),
    let modUp = CGEvent(keyboardEventSource: source, virtualKey: modifier, keyDown: false)
  else { return false }
  modDown.flags = flags
  // Physical arrow keys also carry the numeric pad and function flags.
  let keyFlags = (123...126).contains(key)
    ? flags.union([.maskNumericPad, .maskSecondaryFn]) : flags
  keyDown.flags = keyFlags
  keyUp.flags = keyFlags
  modUp.flags = []
  for event in [modDown, keyDown, keyUp, modUp] {
    event.post(tap: .cghidEventTap)
  }
  releaseStuckModifiers()
  return true
}


@MainActor func insertSelectedText(_ text: String, target: pid_t) -> Bool? {
  let app = AXUIElementCreateApplication(target)
  AXUIElementSetMessagingTimeout(app, 0.2)
  var focus: CFTypeRef?
  guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &focus) == .success,
    let focus, CFGetTypeID(focus) == AXUIElementGetTypeID() else { return false }
  let field = focus as! AXUIElement
  var role: CFTypeRef?
  var subrole: CFTypeRef?
  var writable = DarwinBoolean(false)
  let selection = kAXSelectedTextAttribute as CFString
  AXUIElementCopyAttributeValue(field, kAXSubroleAttribute as CFString, &subrole)
  guard AXUIElementCopyAttributeValue(field, kAXRoleAttribute as CFString, &role) == .success,
    ["AXTextArea", "AXTextField", "AXComboBox"].contains(role as? String ?? ""),
    subrole as? String != "AXSecureTextField",
    AXUIElementIsAttributeSettable(field, selection, &writable) == .success, writable.boolValue,
    NSWorkspace.shared.frontmostApplication?.processIdentifier == target else { return false }
  let result = AXUIElementSetAttributeValue(field, selection, text as CFString)
  // A timed-out request may have reached the app. Never paste twice.
  if result == .cannotComplete { return nil }
  return result == .success
}
