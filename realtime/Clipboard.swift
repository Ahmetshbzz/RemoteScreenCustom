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
  guard operation == "--paste",
    let target = NSWorkspace.shared.frontmostApplication?.processIdentifier,
    writePlainText(FileHandle.standardInput.readDataToEndOfFile(), to: .general)
  else { return false }
  // Give the pasteboard server time to publish the new item before ⌘V.
  let change = NSPasteboard.general.changeCount
  Thread.sleep(forTimeInterval: 0.045)
  guard target == NSWorkspace.shared.frontmostApplication?.processIdentifier,
    change == NSPasteboard.general.changeCount
  else { return false }
  guard shortcut("paste") else { return false }
  FileHandle.standardOutput.write(Data("\(change)\n".utf8))
  return true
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
  if action == "paste" || action == "copy" {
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
