import AppKit
import ApplicationServices

// Field contents and selections are never read. Match button labels locally only.
private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}
private func element(_ value: CFTypeRef?) -> AXUIElement? {
  guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
  return (value as! AXUIElement)
}
private func bounds(_ item: AXUIElement) -> CGRect? {
  guard let p = attribute(item, "AXPosition"), let s = attribute(item, "AXSize"),
    CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID()
  else { return nil }
  var origin = CGPoint.zero
  var size = CGSize.zero
  guard AXValueGetValue(p as! AXValue, .cgPoint, &origin),
    AXValueGetValue(s as! AXValue, .cgSize, &size)
  else { return nil }
  return CGRect(origin: origin, size: size)
}
enum MicAction: Int {
  case start = 3
  case stop = 4
  static func match(_ label: String) -> MicAction? {
    let key = label.trimmingCharacters(in: .whitespacesAndNewlines)
      .folding(
        options: [.caseInsensitive, .diacriticInsensitive],
        locale: Locale(identifier: "en_US_POSIX"))
    switch key {
    case "dictate", "dictate message", "dictate text", "voice dictation", "start voice dictation",
      "dictation", "start dictation", "start dictating", "microphone",
      "voice input", "voice typing", "start voice input", "record voice message", "use microphone",
      "dikte", "dikte et", "dikteyi aç", "dikteyi ac", "mesaji dikte et", "sesli dikte",
      "dikteyi baslat", "mikrofon", "mikrofonu ac", "sesle yaz", "sesli giris":
      return .start
    case "stop dictation", "stop dictating", "stop voice input", "stop recording",
      "mute microphone",
      "dikteyi durdur", "dikteyi bitir", "kaydı durdur", "mikrofonu kapat":
      return .stop
    default: return nil
    }
  }
}

private func fieldType(_ item: AXUIElement, _ role: String) -> Int? {
  if role == "AXButton" {
    for key in ["AXTitle", "AXDescription", "AXHelp"] {
      if let title = attribute(item, key) as? String, !title.isEmpty {
        if let action = MicAction.match(title), attribute(item, "AXEnabled") as? Bool != false {
          return action.rawValue
        }
      }
    }
    return nil
  }
  guard
    ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField"].contains(
      role),
    attribute(item, "AXEnabled") as? Bool != false,
    attribute(item, "AXEditable") as? Bool != false
  else { return nil }
  return role == "AXSecureTextField"
    || attribute(item, "AXSubrole") as? String == "AXSecureTextField" ? 2 : 1
}
func reportEvent(_ message: [String: Any]) {
  guard let json = try? JSONSerialization.data(withJSONObject: message) else { return }
  try? FileHandle.standardError.write(contentsOf: Data("event:".utf8) + json + Data([10]))
}
// Geometriyi içerik okumadan ekran koordinatlarına dönüştür.
private func fieldRect(_ item: AXUIElement, _ type: Int, display: CGRect) -> [Double]? {
  guard let rect = bounds(item), !rect.isEmpty, display.contains(CGPoint(x: rect.midX, y: rect.midY)) else { return nil }
  return [(rect.minX-display.minX)/display.width, (rect.minY-display.minY)/display.height,
    rect.width/display.width, rect.height/display.height, Double(type)]
}
// A small, bounded map lets Safari focus its editor during the user's tap.
func watchFields() {
  DispatchQueue.global(qos: .utility).async {
    while true {
      autoreleasepool {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.05)
        var fields = [[Double]]()
        defer { reportEvent(["fields": fields]) }
        guard let app = element(attribute(system, "AXFocusedApplication")),
          let window = element(attribute(app, "AXFocusedWindow"))
        else { return }
        let display = CGDisplayBounds(CGMainDisplayID())
        let deadline = now() + 0.065
        // Terminal ve erişilebilirliği büyük olan uygulamalarda odaktaki giriş
        // alanı ağaç taraması zaman sınırına takılmadan önce iletilir.
        if let focus = element(attribute(system, "AXFocusedUIElement")),
          let role = attribute(focus, "AXRole") as? String, let type = fieldType(focus, role), type <= 2,
          let rect = fieldRect(focus, type, display: display) {
          fields.append(rect)
        }
        var queue = [window]
        var index = 0
        while index < queue.count && now() < deadline && fields.count < 32 {
          let node = queue[index]
          index += 1
          guard let role = attribute(node, "AXRole") as? String else { continue }
          if let type = fieldType(node, role), let rect = bounds(node), !rect.isEmpty {
            let center = CGPoint(x: rect.midX, y: rect.midY)
            guard display.contains(center) else { continue }
            if type >= 3 {
              var hit: AXUIElement?
              guard rect.width <= 240, rect.height <= 100,
                AXUIElementCopyElementAtPosition(system, Float(center.x), Float(center.y), &hit)
                  == .success,
                let hit, CFEqual(hit, node)
              else { continue }
            }
            if let entry = fieldRect(node, type, display: display), !fields.contains(entry) { fields.append(entry) }
          } else if !["AXStaticText", "AXButton", "AXImage", "AXMenuBar", "AXScrollBar"].contains(
            role), queue.count < 240,
            let children = attribute(node, "AXChildren") as? [AXUIElement]
          {
            queue.append(contentsOf: children.prefix(240 - queue.count))
          }
        }
      }
      Thread.sleep(forTimeInterval: 0.8)
    }
  }
}
// Check the actual focused control too, e.g. for a just-opened sheet.
func checkFocus(_ id: Int, at point: CGPoint) {
  DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.09) {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.08)
    guard let node = element(attribute(system, "AXFocusedUIElement")),
      let role = attribute(node, "AXRole") as? String, let type = fieldType(node, role), type <= 2,
      let rect = bounds(node), rect.contains(point)
    else { return }
    guard let mapped = fieldRect(node, type, display: CGDisplayBounds(CGMainDisplayID())) else { return }
    reportEvent(["fieldTap": id, "fieldType": type, "fieldRect": mapped])
  }
}
