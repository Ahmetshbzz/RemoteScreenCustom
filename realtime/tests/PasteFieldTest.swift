// Run standalone with Clipboard.swift. Only use a private pasteboard.
import AppKit

@main struct PasteFieldTest {
  @MainActor static func main() {
    _ = NSApplication.shared
    let field = NSTextView(frame: NSRect(x: 0, y: 0, width: 480, height: 120))
    field.string = "a😀 eski son"
    field.setSelectedRange(NSRange(location: 4, length: 4))
    let start = CFRange(location: field.selectedRange().location, length: field.selectedRange().length)
    let sample = "Türkçe İı şçğ \n✅🚀"
    let text = Data(sample.utf8)
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let target: pid_t = 123
    var sent = 0
    let revision = pasteIntoFrontmost(text, board: board, frontmost: { target }) { pid, events in
      sent += 1
      precondition(pid == target)
      precondition(readPlainText(board) == text)
      precondition(events.map(\.type) == [.flagsChanged, .keyDown, .keyUp, .flagsChanged])
      precondition(events.map { $0.getIntegerValueField(.keyboardEventKeycode) } == [55, 9, 9, 55])
      precondition(events.dropLast().allSatisfy { $0.flags.contains(.maskCommand) })
      precondition(events.last?.flags.contains(.maskCommand) == false)
      precondition(field.readSelection(from: board))
    }
    precondition(field.string == "a😀 \(sample) son")
    let end = CFRange(location: field.selectedRange().location, length: field.selectedRange().length)
    let span = insertedSpan(before: start, after: end, expected: sample)
    precondition(span?.location == 4 && span?.length == sample.utf16.count)
    precondition(insertedSpan(before: start, after: start, expected: sample) == nil)
    precondition(insertedSpan(before: start, after: end, expected: sample + "a") == nil)
    precondition(insertedSpan(before: start, after: end, expected: "") == nil)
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
    print("PASS one complete Command-V, private NSTextView selection, UTF-16 span and focus guard")
  }
}
