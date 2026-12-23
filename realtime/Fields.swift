import AppKit
import ApplicationServices

// Query geometry and roles only. Never fetch field contents, labels or selections.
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
private func fieldType(_ item: AXUIElement, _ role: String) -> Int? {
  guard
    ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField"].contains(
      role),
    attribute(item, "AXEnabled") as? Bool != false,
    attribute(item, "AXEditable") as? Bool != false
  else { return nil }
  return role == "AXSecureTextField"
    || attribute(item, "AXSubrole") as? String == "AXSecureTextField" ? 2 : 1
}
private func reportFields(_ message: [String: Any]) {
  guard let json = try? JSONSerialization.data(withJSONObject: message) else { return }
  try? FileHandle.standardError.write(contentsOf: Data("fields:".utf8) + json + Data([10]))
}
// A small, bounded map lets Safari focus its editor during the user's tap.
func watchFields() {
  DispatchQueue.global(qos: .utility).async {
    while true {
      autoreleasepool {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.05)
        var fields = [[Double]]()
        defer { reportFields(["fields": fields]) }
        guard let app = element(attribute(system, "AXFocusedApplication")),
          let window = element(attribute(app, "AXFocusedWindow"))
        else { return }
        let display = CGDisplayBounds(CGMainDisplayID())
        let deadline = now() + 0.065
        var queue = [window]
        var index = 0
        while index < queue.count && now() < deadline && fields.count < 32 {
          let node = queue[index]
          index += 1
          guard let role = attribute(node, "AXRole") as? String else { continue }
          if let type = fieldType(node, role), let rect = bounds(node), !rect.isEmpty {
            let center = CGPoint(x: rect.midX, y: rect.midY)
            guard display.contains(center) else { continue }
            fields.append([
              (rect.minX - display.minX) / display.width,
              (rect.minY - display.minY) / display.height, rect.width / display.width,
              rect.height / display.height, Double(type),
            ])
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
      let role = attribute(node, "AXRole") as? String, let type = fieldType(node, role),
      let rect = bounds(node), rect.contains(point)
    else { return }
    reportFields(["fieldTap": id, "fieldType": type])
  }
}
