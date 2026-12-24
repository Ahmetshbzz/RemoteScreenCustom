import AppKit

@main struct ClipboardTest {
  @MainActor static func main() {
    precondition(shortcutStroke("cut")?.0 == 7)
    precondition(shortcutStroke("redo")?.2 == [.maskCommand, .maskShift])
    precondition(shortcutStroke("copy")?.2 == .maskCommand)
    precondition(shortcutStroke("mission")?.2 == .maskControl)
    precondition(shortcutStroke("unknown") == nil)
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let text = Data("iİıI eE şğüÖç 😃\nSatır 2".utf8)
    precondition(writePlainText(text, to: board))
    let firstRevision = board.changeCount
    precondition(offersPlainText(board))
    precondition(readPlainText(board, revision: firstRevision) == text)
    precondition(writePlainText(text, to: board))
    precondition(readPlainText(board, revision: firstRevision) == nil)
    precondition(!writePlainText(Data(repeating: 65, count: 16385), to: board))
    precondition(!writePlainText(Data([255]), to: board))
    precondition(readPlainText(board) == text)
    board.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
    precondition(!offersPlainText(board))
    precondition(readPlainText(board) == nil)
    print("PASS: isolated pasteboard, Unicode, bounds, concealed content")
  }
}
