import AppKit
import ApplicationServices
import CoreGraphics
import ScreenCaptureKit

private func controlKeyEvent(_ code: CGKeyCode, down: Bool, flags: CGEventFlags = []) -> CGEvent? {
  guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { return nil }
  event.flags = flags
  if code == 51 {
    // Targeted events need the delete character as well as the virtual code.
    var delete: UniChar = 0x7f
    event.keyboardSetUnicodeString(stringLength: 1, unicodeString: &delete)
  }
  return event
}

enum InputResult: Equatable { case accepted, rejected, textChanged, permissionLost }

@MainActor
final class Input {
  private let permissions: () -> Bool
  private let selectRange: @MainActor (String) -> TextSelectionResult
  private let postEditEvent: (CGEvent, pid_t?) -> Void
  private let readField: (Int, CGPoint) -> Void
  private let probeStart: (Int, Double, Double) -> Void
  private let probePosted: (Int, Double) -> Void
  enum Interaction { case keyboard, tap, scroll }
  private let beforeInput: (Double, Interaction) -> Void
  init(permissions: @escaping () -> Bool = { CGPreflightScreenCaptureAccess() && AXIsProcessTrusted() },
       readField: @escaping (Int, CGPoint) -> Void = { probeField($0, at: $1) },
       probeStart: @escaping (Int, Double, Double) -> Void = { _, _, _ in },
       probePosted: @escaping (Int, Double) -> Void = { _, _ in },
       beforeInput: @escaping (Double, Interaction) -> Void = { _, _ in },
       selectRange: @escaping @MainActor (String) -> TextSelectionResult = { selectTextBeforeCaret($0) },
       postEditEvent: @escaping (CGEvent, pid_t?) -> Void = { event, pid in
         if let pid { event.postToPid(pid) }
         else { event.post(tap: .cghidEventTap) }
       }) {
    self.readField = readField
    self.permissions = permissions
    self.probeStart = probeStart
    self.probePosted = probePosted
    self.beforeInput = beforeInput
    self.selectRange = selectRange
    self.postEditEvent = postEditEvent
  }
  func receive(_ line: String) -> InputResult {
    let receivedAt = now()
    guard permissions() else { return .permissionLost }
    guard let req = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { return .rejected }
    let result = handle(req, receivedAt: receivedAt)
    if result["textChanged"] as? Bool == true { return .textChanged }
    return result["ok"] as? Bool == true ? .accepted : .rejected
  }
  private let keyboard = Keyboard()
  var dragging: CGPoint?
  private var dragClicks: Int64 = 1
  func release() {
    releaseStuckModifiers()
    guard let p = dragging else { return }
    dragging = nil
    postMouse(.leftMouseUp, at: p, button: .left, clicks: dragClicks)
    dragClicks = 1
  }
  private func postMouse(_ type: CGEventType, at point: CGPoint, button: CGMouseButton, clicks: Int64 = 1) {
    let source = CGEventSource(stateID: .hidSystemState)
    guard
      let event = CGEvent(
        mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button)
    else { return }
    // HID state copies a stuck Control flag onto the click, and macOS then
    // treats that ordinary tap as a right-click.
    event.flags = []
    if type != .mouseMoved { event.setIntegerValueField(.mouseEventClickState, value: clicks) }
    event.post(tap: .cghidEventTap)
  }
  private func handle(_ req: [String: Any], receivedAt: Double) -> [String: Any] {
    let action = req["action"] as? String
    guard action == "input" else { return ["ok": false, "error": "unknown action"] }
    let kind = req["kind"] as? String ?? ""
    let probeID: Int?
    if let raw = req["latencyProbe"] {
      guard kind == "tap", let value = raw as? NSNumber,
        CFGetTypeID(value) != CFBooleanGetTypeID(),
        let id = raw as? Int, (1...2_147_483_647).contains(id)
      else { return ["ok": false, "error": "bad latency probe"] }
      probeID = id
    } else { probeID = nil }
    if kind == "shortcut" {
      return ["ok": shortcut(req["key"] as? String ?? "")]
    }
    if kind == "edit" {
      guard let move = req["move"] as? Int, (-512...512).contains(move),
        let erase = req["erase"] as? Int, (0...512).contains(erase),
        let text = req["text"] as? String, text.utf16.count <= 512
      else { return ["ok": false] }
      var target: pid_t?
      func post(_ event: CGEvent) {
        postEditEvent(event, target)
      }
      func press(_ code: CGKeyCode, _ count: Int) {
        for _ in 0..<count {
          for down in [true, false] {
            if let event = controlKeyEvent(code, down: down) { post(event) }
          }
        }
      }
      beforeInput(now(), .keyboard)
      press(move < 0 ? 123 : 124, abs(move))
      if erase > 1, move == 0, let expected = req["expected"] as? String,
        expected.count == erase, expected.utf16.count <= 512 {
        switch selectRange(expected) {
        case .selected(let pid): target = pid; press(51, 1)
        case .unavailable: press(51, erase)
        case .changed: return ["ok": false, "textChanged": true]
        }
      } else {
        press(51, erase)
      }
      if !text.isEmpty { keyboard.events(for: text, emit: post) }
      releaseStuckModifiers()
    } else if kind == "text" {
      guard let text = req["text"] as? String, text.utf16.count <= 512 else {
        return ["ok": false, "error": "bad text"]
      }
      beforeInput(now(), .keyboard)
      keyboard.events(for: text) { $0.post(tap: .cghidEventTap) }
      releaseStuckModifiers()
    } else if kind == "key" {
      let codes: [String: CGKeyCode] = [
        "Backspace": 51, "Enter": 36, "Escape": 53, "Tab": 48, "ArrowLeft": 123, "ArrowRight": 124,
        "ArrowDown": 125, "ArrowUp": 126, "Delete": 117, "Space": 49,
        "Home": 115, "End": 119, "PageUp": 116, "PageDown": 121,
      ]
      guard let key = req["key"] as? String, let code = codes[key] else {
        return ["ok": false, "error": "bad key"]
      }
      beforeInput(now(), .keyboard)
      if ["Tab","Enter","Escape"].contains(key) { invalidateFieldMap() }
      let shifted = req["shift"] as? Bool == true
      func keyEvent(_ code: CGKeyCode, down: Bool, flags: CGEventFlags) {
        controlKeyEvent(code, down: down, flags: flags)?.post(tap: .cghidEventTap)
      }
      // Flag-only Shift olayları fiziksel tuşu basılı bırakabilir.
      if shifted { keyEvent(56, down: true, flags: .maskShift) }
      for isDown in [true, false] {
        keyEvent(code, down: isDown, flags: shifted ? .maskShift : [])
      }
      if shifted { keyEvent(56, down: false, flags: []) }
    } else {
      guard let x = req["x"] as? Double, let y = req["y"] as? Double,
        x.isFinite, y.isFinite, (0...1).contains(x), (0...1).contains(y)
      else { return ["ok": false, "error": "bad point"] }
      let bounds = CGDisplayBounds(CGMainDisplayID())
      let point = CGPoint(
        x: bounds.minX + x * max(0, bounds.width - 1),
        y: bounds.minY + y * max(0, bounds.height - 1))
      if kind == "fieldProbe" {
        guard let id = req["probeID"] as? Int, (1...2_147_483_647).contains(id) else { return ["ok": false] }
        readField(id, point)
      } else if kind == "move" {
        if dragging == nil { postMouse(.mouseMoved, at: point, button: .left) }
      } else if kind == "tap" {
        if req["tapID"] != nil {
          guard let id = req["tapID"] as? Int, (1...2_147_483_647).contains(id) else { return ["ok": false] }
        }
        let postAt = now()
        beforeInput(postAt, .tap)
        if let probeID { probeStart(probeID, receivedAt, postAt) }
        releaseStuckModifiers()
        for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
          postMouse(type, at: point, button: .left, clicks: req["clicks"] as? Int == 2 ? 2 : 1)
        }
        if let probeID { probePosted(probeID, now()) }
        if let id = req["tapID"] as? Int { checkFocus(id, at: point) }
        else { invalidateFieldMap() }
      } else if kind == "right" {
        releaseStuckModifiers()
        postMouse(.mouseMoved, at: point, button: .left)
        for type in [CGEventType.rightMouseDown, .rightMouseUp] {
          postMouse(type, at: point, button: .right)
        }
      } else if kind == "scroll" {
        let dx = req["dx"] as? Int ?? 0
        guard let dy = req["dy"] as? Int, (-720...720).contains(dy), (-720...720).contains(dx)
        else {
          return ["ok": false, "error": "bad scroll"]
        }
        invalidateFieldMap()
        let source = CGEventSource(stateID: .hidSystemState)
        postMouse(.mouseMoved, at: point, button: .left)
        if let scroll = CGEvent(
          scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(dy),
          wheel2: Int32(dx),
          wheel3: 0)
        {
          beforeInput(now(), .scroll)
          scroll.flags = []
          scroll.post(tap: .cghidEventTap)
        }
      } else if kind == "dragStart" {
        release()
        dragging = point
        dragClicks = req["clicks"] as? Int == 2 ? 2 : 1
        beforeInput(now(), .tap)
        postMouse(.leftMouseDown, at: point, button: .left, clicks: dragClicks)
      } else if kind == "dragMove" || kind == "dragEnd" {
        if dragging != nil {
          if dragging != point {
            dragging = point
            postMouse(.leftMouseDragged, at: point, button: .left, clicks: dragClicks)
          }
          if kind == "dragEnd" { invalidateFieldMap(); release() }
        }
      } else {
        return ["ok": false, "error": "bad input"]
      }
    }
    return ["ok": true]
  }
}
