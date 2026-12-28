// Run standalone with Clipboard.swift. Only use a private pasteboard.
import AppKit

@main struct PasteFieldTest {
  @MainActor static func main() {
    let text = Data("Türkçe İı şçğ \n✅".utf8)
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let target: pid_t = 123
    var sent = 0
    let revision = pasteIntoFrontmost(text, board: board, frontmost: { target }) { pid, events in
      sent += 1
      precondition(pid == target)
      precondition(readPlainText(board) == text)
      precondition(events.map(\.type) == [.keyDown, .keyUp])
      precondition(events.allSatisfy {
        $0.flags.contains(.maskCommand) && $0.getIntegerValueField(.keyboardEventKeycode) == 9
      })
    }
    precondition(revision == board.changeCount && sent == 1)
    var focusChecks = 0
    let moved = pasteIntoFrontmost(text, board: board, frontmost: {
      focusChecks += 1
      return focusChecks == 1 ? target : target + 1
    }) { _, _ in preconditionFailure("Must not deliver to the wrong app") }
    precondition(moved == nil)
    let missing = pasteIntoFrontmost(text, board: board, frontmost: { nil }) { _, _ in
      preconditionFailure("Must not deliver without a target")
    }
    precondition(missing == nil)
    print("PASS first paste sends one Command-V pair with the new clipboard and rejects changed focus")
  }
}
