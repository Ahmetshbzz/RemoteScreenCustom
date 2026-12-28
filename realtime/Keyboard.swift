import AppKit
import Carbon.HIToolbox

// Physical keys matter to apps that inspect keyCode as well as the Unicode text.
// Keep the iPhone's exact Unicode scalars when the Mac has a different layout.
@MainActor
final class Keyboard {
  struct Stroke {
    let code: CGKeyCode
    let flags: CGEventFlags
  }
  private var layoutData: CFData?
  private var strokes: [Unicode.Scalar: Stroke] = [:]

  init() {
    // Input is constructed after capture startup. Resolve the layout while
    // RTC connects so the first key need not build the printable-key map.
    // events(for:) still checks for a layout change on every command.
    refreshLayout()
  }

  private func refreshLayout() {
    guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
      let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
    else {
      strokes.removeAll()
      layoutData = nil
      return
    }
    let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue()
    if let layoutData, CFEqual(data, layoutData) { return }
    strokes.removeAll()
    layoutData = data
    guard let bytes = CFDataGetBytePtr(data) else { return }
    let layout = UnsafeRawPointer(bytes).assumingMemoryBound(to: UCKeyboardLayout.self)
    let keyboardType = UInt32(LMGetKbdType())
    // Search printable keys only. Never synthesize Command/Control/Option shortcuts.
    let printable = (0...50).filter { ![36, 48].contains($0) }
    for shifted in [false, true] {
      for key in printable {
        var dead: UInt32 = 0
        var count = 0
        var buf = [UniChar](repeating: 0, count: 8)
        let result = UCKeyTranslate(
          layout, UInt16(key), UInt16(kUCKeyActionDown),
          shifted ? UInt32(shiftKey >> 8) : 0, keyboardType,
          OptionBits(kUCKeyTranslateNoDeadKeysMask),
          &dead, buf.count, &count, &buf)
        guard result == noErr, count == 1, let scalar = Unicode.Scalar(buf[0]),
          scalar.value >= 32, strokes[scalar] == nil
        else { continue }
        strokes[scalar] = Stroke(code: CGKeyCode(key), flags: shifted ? .maskShift : [])
      }
    }
  }

  private func shiftEvent(down: Bool) -> CGEvent? {
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 56, keyDown: down) else {
      return nil
    }
    event.flags = down ? .maskShift : []
    return event
  }

  func events(for text: String, emit: (CGEvent) -> Void) {
    refreshLayout()
    for scalar in text.unicodeScalars {
      let stroke = strokes[scalar] ?? Stroke(code: 0, flags: [])
      var units = Array(String(scalar).utf16)
      let shifted = stroke.flags.contains(.maskShift)
      // A letter posted with the Shift flag can leave Shift down. Hold and
      // release the Shift key around that letter instead.
      if shifted, let down = shiftEvent(down: true) { emit(down) }
      for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: stroke.code, keyDown: down)
        else { continue }
        event.flags = stroke.flags
        event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
        emit(event)
      }
      if shifted, let up = shiftEvent(down: false) { emit(up) }
    }
  }
}
