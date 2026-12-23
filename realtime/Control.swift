import AppKit
import ApplicationServices
import CoreGraphics
import ScreenCaptureKit

final class Input {
  var dragging: CGPoint?
  func release() {
    guard let p = dragging else { return }
    dragging = nil
    CGEvent(
      mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?
      .post(tap: .cghidEventTap)
  }
  func handle(_ req: [String: Any]) -> [String: Any] {
    guard CGPreflightScreenCaptureAccess(), AXIsProcessTrusted() else { return ["ok": false] }
    let action = req["action"] as? String
    let displayID = CGMainDisplayID()
    let bounds = CGDisplayBounds(displayID)
    guard action == "input" else { return ["ok": false, "error": "unknown action"] }
    let kind = req["kind"] as? String ?? ""
    if kind == "text" {
      guard let text = req["text"] as? String, text.utf16.count <= 512 else {
        return ["ok": false, "error": "bad text"]
      }
      for scalar in text.unicodeScalars {
        var units = Array(String(scalar).utf16)
        for isDown in [true, false] {
          let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: isDown)
          event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
          event?.post(tap: .cghidEventTap)
        }
      }
    } else if kind == "key" {
      let codes: [String: CGKeyCode] = [
        "Backspace": 51, "Enter": 36, "Escape": 53, "Tab": 48, "ArrowLeft": 123, "ArrowRight": 124,
        "ArrowDown": 125, "ArrowUp": 126, "Delete": 117, "Space": 49,
      ]
      guard let key = req["key"] as? String, let code = codes[key] else {
        return ["ok": false, "error": "bad key"]
      }
      for isDown in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: isDown)?.post(
          tap: .cghidEventTap)
      }
    } else {
      guard let x = req["x"] as? Double, let y = req["y"] as? Double,
        x.isFinite, y.isFinite, (0...1).contains(x), (0...1).contains(y)
      else { return ["ok": false, "error": "bad point"] }
      let point = CGPoint(
        x: bounds.minX + x * max(0, bounds.width - 1),
        y: bounds.minY + y * max(0, bounds.height - 1))
      let source = CGEventSource(stateID: .hidSystemState)
      if kind == "tap" {
        for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
          CGEvent(
            mouseEventSource: source, mouseType: type, mouseCursorPosition: point,
            mouseButton: .left)?
            .post(tap: .cghidEventTap)
        }
      } else if kind == "right" {
        for type in [CGEventType.rightMouseDown, .rightMouseUp] {
          CGEvent(
            mouseEventSource: source, mouseType: type, mouseCursorPosition: point,
            mouseButton: .right
          )?.post(tap: .cghidEventTap)
        }
      } else if kind == "scroll" {
        guard let dy = req["dy"] as? Int, (-720...720).contains(dy) else {
          return ["ok": false, "error": "bad scroll"]
        }
        CGEvent(
          mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point,
          mouseButton: .left)?.post(tap: .cghidEventTap)
        CGEvent(
          scrollWheelEvent2Source: source, units: .pixel, wheelCount: 1, wheel1: Int32(dy),
          wheel2: 0,
          wheel3: 0)?.post(tap: .cghidEventTap)
      } else if kind == "dragStart" {
        release()
        dragging = point
        CGEvent(
          mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point,
          mouseButton: .left)?.post(tap: .cghidEventTap)
      } else if kind == "dragMove" || kind == "dragEnd" {
        if dragging != nil {
          dragging = point
          CGEvent(
            mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: point,
            mouseButton: .left)?.post(tap: .cghidEventTap)
          if kind == "dragEnd" { release() }
        }
      } else {
        return ["ok": false, "error": "bad input"]
      }
    }
    return ["ok": true]
  }
}
