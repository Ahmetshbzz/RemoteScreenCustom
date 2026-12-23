import AppKit
import Carbon.HIToolbox

@main struct KeyboardTest {
  @MainActor static func main() {
    _ = NSApplication.shared
    let keyboard = Keyboard()
    let field = NSTextView(frame: NSRect(x: 0, y: 0, width: 620, height: 160))
    field.isAutomaticTextReplacementEnabled = false
    field.isAutomaticSpellingCorrectionEnabled = false
    let address = "eeE deneme@example.com iİıI çÇğĞöÖşŞüÜ"
    keyboard.events(for: address) { event in
      if event.type == .keyDown, let native = NSEvent(cgEvent: event) {
        field.keyDown(with: native)
      }
    }
    precondition(field.string == address)
    for text in ["eEeEeee", "deneme@example.com", "iİıI çÇğĞöÖşŞüÜ", "e\u{301}😃"] {
      var events: [CGEvent] = []
      keyboard.events(for: text) { events.append($0) }
      precondition(events.count == 2 * text.unicodeScalars.count)
      for (index, scalar) in text.unicodeScalars.enumerated() {
        for direction in 0...1 {
          let event = events[index * 2 + direction]
          precondition(event.type == (direction == 0 ? .keyDown : .keyUp))
          let code = event.getIntegerValueField(.keyboardEventKeycode)
          if scalar == "e" || scalar == "E" { precondition(code != 0) }
          precondition(
            event.flags.intersection([.maskCommand, .maskControl, .maskAlternate]).isEmpty)
          var units = [UniChar](repeating: 0, count: 8)
          var count = 0
          event.keyboardGetUnicodeString(
            maxStringLength: units.count, actualStringLength: &count, unicodeString: &units)
          precondition(Array(units.prefix(count)) == Array(String(scalar).utf16))
        }
      }
    }
    print("PASS: key pairs, e/E, email, Turkish I variants, marks and emoji")
  }
}
