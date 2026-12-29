// Run standalone with Clipboard.swift. Only use a private pasteboard.
import AppKit

@MainActor private final class Probe: PasteDestination {
  var before: CFRange? = CFRange(location: 1, length: 0)
  var current = true, sends = 0, reads = 0, publishAt = 3
  func isCurrent() -> Bool { current }
  func inspect(_ expected: String) -> PasteReceipt {
    reads += 1
    return reads == publishAt ? .verified : .mismatch
  }
  func run(loseFocus: Bool = false) async -> PasteReceipt {
    await withCheckedContinuation { result in
      deliverInlinePaste("a", target: self, send: {
        sends += 1
        if loseFocus { current = false }
      }, reply: { result.resume(returning: $0) })
    }
  }
}

@main struct PasteFieldTest {
  @MainActor static func main() async {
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
    let old = CFRange(location: 4, length: 0)
    let advanced = CFRange(location: 10, length: 0)
    let shifted = insertedSpan(before: old, after: advanced, expected: "İ😀", priorCount: 8, currentCount: 14)
    precondition(shifted?.location == 7 && shifted?.length == 3)
    precondition(insertedSpan(before: old, after: advanced, expected: "İ😀", priorCount: 12, currentCount: 12) == nil)
    precondition(insertedSpan(before: old, after: advanced, expected: "İ😀") == nil)
    precondition(insertedSpan(before: old, after: old, expected: "İ😀", priorCount: 4, currentCount: 7)?.location == 4)
    precondition(insertedSpan(before: old, after: old, expected: "İ😀", priorCount: 4, currentCount: 4) == nil)
    precondition(insertedSpan(before: old, after: old, expected: "İ😀", priorCount: 9, currentCount: 12) == nil)
    precondition(insertedSpan(before: old, after: start, expected: "İ😀", priorCount: 4, currentCount: 7) == nil)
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
    let delayed = Probe()
    let verified = await delayed.run()
    precondition(verified == .verified && delayed.sends == 1 && delayed.reads == 3)
    let slow = Probe()
    slow.publishAt = 8
    let slowResult = await slow.run()
    precondition(slowResult == .verified && slow.sends == 1 && slow.reads == 8)
    let switched = Probe()
    let mismatch = await switched.run(loseFocus: true)
    precondition(mismatch == .mismatch && switched.sends == 1 && switched.reads == 0)
    let blocked = await switched.run()
    precondition(blocked == .mismatch && switched.sends == 1 && switched.reads == 0)
    let noRange = Probe()
    noRange.before = nil
    let unavailable = await noRange.run()
    precondition(unavailable == .unavailable && noRange.sends == 1 && noRange.reads == 0)
    print("PASS delayed paste verification retries reads only, changed focus and unavailable range")
  }
}
