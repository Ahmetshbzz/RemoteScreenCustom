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
      var cursor = 0
      for scalar in text.unicodeScalars {
        let shifted =
          cursor < events.count
          && events[cursor].getIntegerValueField(.keyboardEventKeycode) == 56
        if shifted {
          precondition(events[cursor].type == .flagsChanged)
          precondition(events[cursor].flags.contains(.maskShift))
          cursor += 1
        }
        for direction in 0...1 {
          precondition(cursor < events.count)
          let event = events[cursor]
          cursor += 1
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
        if shifted {
          precondition(cursor < events.count)
          precondition(events[cursor].type == .flagsChanged)
          precondition(events[cursor].getIntegerValueField(.keyboardEventKeycode) == 56)
          precondition(!events[cursor].flags.contains(.maskShift))
          cursor += 1
        }
      }
      precondition(cursor == events.count)
    }
    print("PASS: key pairs, e/E, email, Turkish I variants, marks and emoji")
  }
}
