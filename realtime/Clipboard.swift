import AppKit
import ApplicationServices

@MainActor func readPlainText(_ board: NSPasteboard) -> Data? {
  let sensitive = ["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType"]
  guard !(board.types ?? []).contains(where: { sensitive.contains($0.rawValue) }),
    let value = board.string(forType: .string), (1...16384).contains(value.utf8.count)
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
  if operation == "--copy" {
    guard let data = readPlainText(.general) else { return false }
    FileHandle.standardOutput.write(data)
    return true
  }
  guard operation == "--paste",
    let target = NSWorkspace.shared.frontmostApplication?.processIdentifier,
    writePlainText(FileHandle.standardInput.readDataToEndOfFile(), to: .general)
  else { return false }
  // Give the pasteboard server time to publish the new item before ⌘V.
  let change = NSPasteboard.general.changeCount
  Thread.sleep(forTimeInterval: 0.045)
  guard target == NSWorkspace.shared.frontmostApplication?.processIdentifier,
    change == NSPasteboard.general.changeCount else { return false }
  return shortcut("paste")
}

func shortcut(_ action: String) -> Bool {
  let keys: [String: (CGKeyCode, CGEventFlags)] = [
    "copy": (8, .maskCommand), "paste": (9, .maskCommand),
    "selectAll": (0, .maskCommand), "undo": (6, .maskCommand),
    "back": (33, .maskCommand), "forward": (30, .maskCommand),
    "left": (123, .maskControl), "right": (124, .maskControl),
    "mission": (126, .maskControl), "windows": (125, .maskControl),
  ]
  guard let (key, flags) = keys[action] else { return false }
  if action == "paste" {
    // Send the complete modifier sequence for apps that track Command separately.
    let source = CGEventSource(stateID: .combinedSessionState)
    guard let cmdDown = CGEvent(keyboardEventSource: source, virtualKey: 55, keyDown: true),
      let vDown = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
      let vUp = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false),
      let cmdUp = CGEvent(keyboardEventSource: source, virtualKey: 55, keyDown: false)
    else { return false }
    for event in [cmdDown, vDown, vUp, cmdUp] {
      event.flags = event === cmdUp ? [] : .maskCommand
      event.post(tap: .cghidEventTap)
    }
    return true
  }
  for down in [true, false] {
    guard let e = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down)
    else { return false }
    e.flags = flags
    e.post(tap: .cghidEventTap)
  }
  return true
}
