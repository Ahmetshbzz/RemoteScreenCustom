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
    writePlainText(FileHandle.standardInput.readDataToEndOfFile(), to: .general)
  else { return false }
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
  for down in [true, false] {
    guard let e = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down)
    else { return false }
    e.flags = flags
    e.post(tap: .cghidEventTap)
  }
  return true
}
