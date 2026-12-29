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
  private let pasteDestination: @MainActor () -> (any PasteDestination)?
  private let pasteboard: @MainActor () -> NSPasteboard
  private var checkingPaste = false
  private let permissions: () -> Bool
  private let selectRange: @MainActor (String, Int) async -> TextSelectionResult
  private var unfinished: (id: Int, pid: pid_t, expires: Double, check: CheckSelection)?
  private let releaseModifiers: () -> Void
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
       selectRange: @escaping @MainActor (String, Int) async -> TextSelectionResult = { await selectTextBeforeCaret($0, endOffset: $1) },
       pasteDestination: @escaping @MainActor () -> (any PasteDestination)? = { focusedPasteDestination() },
       pasteboard: @escaping @MainActor () -> NSPasteboard = { .general },
       releaseModifiers: @escaping () -> Void = releaseStuckModifiers,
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
    self.pasteDestination = pasteDestination
    self.pasteboard = pasteboard
    self.postEditEvent = postEditEvent
    self.releaseModifiers = releaseModifiers
  }
  func receive(_ line: String, reply: @escaping ([String: Any]) -> Void = reportEvent) async -> InputResult {
    let receivedAt = now()
    guard permissions() else { return .permissionLost }
    guard let req = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { return .rejected }
    if req["kind"] as? String == "finishDelete" {
      let pending = unfinished
      unfinished = nil
      guard req.count == 4, req["action"] as? String == "input",
        let id = req["editID"] as? Int, let prior = req["previousID"] as? Int,
        (1...2_147_483_647).contains(id), (1...2_147_483_647).contains(prior), prior != id,
        [req["editID"],req["previousID"]].allSatisfy({ ($0 as? NSNumber).map { CFGetTypeID($0) != CFBooleanGetTypeID() } == true })
      else { return .rejected }
      guard let pending, pending.id == prior, now() < pending.expires, pending.check(),
        let down = controlKeyEvent(51, down: true), let up = controlKeyEvent(51, down: false) else {
        reply(["editAck": id, "accepted": false])
        return .textChanged
      }
      beforeInput(now(), .keyboard)
      postEditEvent(down, pending.pid)
      postEditEvent(up, pending.pid)
      releaseModifiers()
      reply(["editAck": id, "accepted": true])
      return .accepted
    }
    if req["kind"] as? String != "fieldProbe" { unfinished = nil }
    // Reject the whole edit before moving the caret, selecting or erasing.
    // Only explicit key commands may issue Return. Clipboard text stays data.
    if let kind = req["kind"] as? String, kind == "text" || kind == "edit",
       let text = req["text"] as? String,
       text.unicodeScalars.contains(where: {
         $0.value < 32 || (127...159).contains($0.value) || $0.value == 0x2028 || $0.value == 0x2029
       }) { return .rejected }
    if req["kind"] as? String == "boardPaste" || req["boardID"] != nil {
      guard req.count == 4, req["action"] as? String == "input", req["kind"] as? String == "boardPaste",
        let number = req["boardID"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
        let id = req["boardID"] as? Int, (1...2_147_483_647).contains(id),
        let text = req["text"] as? String, (1...16384).contains(text.utf8.count),
        !text.unicodeScalars.contains(where: { $0.value < 32 && ![9, 10, 13].contains($0.value) })
      else { return .rejected }
      return await pasteFromBoard(text, id: id, reply: reply)
    }
    if let raw = req["pasteID"] {
      guard req["action"] as? String == "input", req["kind"] as? String == "text",
        req["editID"] == nil, req["latencyProbe"] == nil,
        let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
        let id = raw as? Int, (1...2_147_483_647).contains(id),
        let text = req["text"] as? String, (1...512).contains(text.utf16.count),
        !text.unicodeScalars.contains(where: { $0.value < 32 || [127, 0x200b, 0x2028, 0x2029].contains($0.value) })
      else { return .rejected }
      guard !checkingPaste else {
        reply(["pasteAck": id, "receipt": PasteReceipt.mismatch.rawValue])
        return .textChanged
      }
      checkingPaste = true
      deliverInlinePaste(text, target: pasteDestination(), send: {
        beforeInput(now(), .keyboard)
        keyboard.events(for: text) { postEditEvent($0, nil) }
        releaseModifiers()
      }, reply: { [weak self] receipt in
        self?.checkingPaste = false
        reply(["pasteAck": id, "receipt": receipt.rawValue])
      })
      return .accepted
    }
    let editID = req["editID"] as? Int
    if let raw = req["editID"] {
      guard req["kind"] as? String == "edit", req["expected"] is String,
        let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
        let editID, (1...2_147_483_647).contains(editID) else { return .rejected }
    }
    let result = await handle(req, receivedAt: receivedAt)
    // This acknowledges dispatch, never the target application's final content.
    if let editID {
      var ack: [String: Any] = ["editAck": editID, "accepted": result["ok"] as? Bool == true]
      if unfinished?.id == editID { ack["canFinishDelete"] = true }
      reply(ack)
    }
    if result["textChanged"] as? Bool == true {
      if editID == nil { reply(["textChanged": true]) }
      return .textChanged
    }
    return result["ok"] as? Bool == true ? .accepted : .rejected
  }
  // CommandReader awaits publication and dispatch in input order. The main
  // actor stays free to capture frames while the pasteboard settles.
  private func pasteFromBoard(_ text: String, id: Int, reply: @escaping ([String: Any]) -> Void) async -> InputResult {
    guard !checkingPaste, let original = pasteDestination(), original.isCurrent(),
      let events = shortcutEvents("paste") else {
      reply(["boardAck": id, "verified": false])
      return .textChanged
    }
    let board = pasteboard()
    let data = Data(text.utf8)
    guard writePlainText(data, to: board) else {
      reply(["boardAck": id, "verified": false])
      return .textChanged
    }
    checkingPaste = true
    let revision = board.changeCount
    try? await Task.sleep(for: .milliseconds(45))
    // Refresh the caret after prior keystrokes, but never switch fields.
    guard !Task.isCancelled, permissions(), let target = pasteDestination(),
      original.isCurrent(), readPlainText(board, revision: revision) == data else {
      checkingPaste = false
      reply(["boardAck": id, "verified": false, "revision": revision])
      return .textChanged
    }
    let expected = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
    deliverInlinePaste(expected, target: target, send: {
      beforeInput(now(), .keyboard)
      for event in events { postEditEvent(event, nil) }
      releaseModifiers()
    }, reply: { [weak self] result in
      self?.checkingPaste = false
      reply(["boardAck": id, "verified": result == .verified, "revision": revision])
    })
    return .accepted
  }
  private let keyboard = Keyboard()
  var dragging: CGPoint?
  private var dragClicks: Int64 = 1
  func release() {
    unfinished = nil
    releaseModifiers()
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
  private func handle(_ req: [String: Any], receivedAt: Double) async -> [String: Any] {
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
      // A disagreement about Unicode segmentation must not silently downgrade
      // an exact-range edit to a series of unverified Backspace events.
      let endOffset = req["endOffset"] as? Int ?? 0
      if req["expected"] != nil {
        guard let expected = req["expected"] as? String, erase > 1,
          (-512...512).contains(endOffset), endOffset.signum() == move.signum(), abs(endOffset) >= abs(move),
          expected.count == erase, expected.utf16.count <= 512
        else { return ["ok": false, "textChanged": true] }
      }
      beforeInput(now(), .keyboard)
      func keyEdit() {
        press(move < 0 ? 123 : 124, abs(move))
        press(51, erase)
      }
      if let expected = req["expected"] as? String {
        switch await selectRange(expected, endOffset) {
        case .selected(let pid): target = pid; press(51, 1)
        case .pending(let pid, let check):
          if text.isEmpty, let id = req["editID"] as? Int {
            unfinished = (id, pid, now() + 15, check)
            Task { @MainActor [weak self] in
              try? await Task.sleep(for: .seconds(15))
              if self?.unfinished?.id == id { self?.unfinished = nil }
            }
          }
          return ["ok": false, "textChanged": true]
        case .unavailable: keyEdit()
        case .changed: return ["ok": false, "textChanged": true]
        }
      } else { keyEdit() }
      if !text.isEmpty { keyboard.events(for: text, emit: post) }
      releaseModifiers()
    } else if kind == "text" {
      guard let text = req["text"] as? String, text.utf16.count <= 512 else {
        return ["ok": false, "error": "bad text"]
      }
      beforeInput(now(), .keyboard)
      keyboard.events(for: text) { postEditEvent($0, nil) }
      releaseModifiers()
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
        if let event = controlKeyEvent(code, down: down, flags: flags) { postEditEvent(event, nil) }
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
        releaseModifiers()
        for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
          postMouse(type, at: point, button: .left, clicks: req["clicks"] as? Int == 2 ? 2 : 1)
        }
        if let probeID { probePosted(probeID, now()) }
        if let id = req["tapID"] as? Int { checkFocus(id, at: point) }
        else { invalidateFieldMap() }
      } else if kind == "right" {
        releaseModifiers()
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
