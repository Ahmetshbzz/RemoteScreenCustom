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
// Görünür pencerenin üst araç çubuğu, orta arama alanı ve alt yazma alanı.
// Noktalar yalnız hit-test içindir, hiçbir tıklama veya içerik okuması yapılmaz.
func fieldSamplePoints(_ rect: CGRect, _ display: CGRect) -> [CGPoint] {
  let visible = rect.intersection(display)
  guard !visible.isNull, visible.width >= 80, visible.height >= 80 else { return [] }
  let xs = [0.50, 0.28, 0.72].map { visible.minX + visible.width * $0 }
  let ys = [visible.minY + 55, visible.minY + 80,
            visible.maxY - 55, visible.maxY - 100,
            visible.midY, visible.midY + visible.height * 0.13]
  return ys.flatMap { y in xs.map { CGPoint(x: $0, y: y) } }.filter { visible.contains($0) }
}
private func visibleFieldWindows() -> [(id: Int, pid: pid_t, rect: CGRect)] {
  let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  return windows.compactMap { w in
    guard w[kCGWindowLayer as String] as? Int == 0,
      let id = w[kCGWindowNumber as String] as? Int,
      let pid = w[kCGWindowOwnerPID as String] as? Int32,
      let b = w[kCGWindowBounds as String] as? [String: CGFloat],
      let x = b["X"], let y = b["Y"], let width = b["Width"], let height = b["Height"],
      width >= 80, height >= 80 else { return nil }
    return (id, pid, CGRect(x:x,y:y,width:width,height:height))
  }.prefix(4).map { $0 }
}
// Harita için öncelikli odak, ardından görünür pencere hit-test'leri ve erişilebilirlik ağacı.
func watchFields() {
  DispatchQueue.global(qos: .utility).async {
    var sampled = [(rect: [Double], at: Double)]()
    var lastLayout = "", sampleIndex = 0
    while true {
      autoreleasepool {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.05)
        let display = CGDisplayBounds(CGMainDisplayID())
        let windows = visibleFieldWindows()
        let layout = windows.map { "\($0.id):\($0.rect)" }.joined(separator:"|") + "\(display)"
        if layout != lastLayout { sampled.removeAll(); sampleIndex=0; lastLayout=layout }
        sampled.removeAll { now()-$0.at > 2.2 }
        var fields = [[Double]](), scanned=0, foundFocus=false, foundWindow=false
        func add(_ r: [Double]) { if !fields.contains(r) && fields.count<32 { fields.append(r) } }
        defer { reportEvent(["fields": fields, "fieldScan": ["visited":scanned,"focused":foundFocus,"window":foundWindow,"samples":sampled.count]]) }
        let app = element(attribute(system, "AXFocusedApplication")) ?? windows.first.map { AXUIElementCreateApplication($0.pid) }
        if let app { AXUIElementSetMessagingTimeout(app, 0.05) }
        if let focus=element(attribute(system,"AXFocusedUIElement")),
           let role=attribute(focus,"AXRole") as? String, let type=fieldType(focus,role),type<=2,
           let entry=fieldRect(focus,type,display:display) {
          add(entry); foundFocus=true
        }
        // Doğrudan görünen kontrolü sorgula. Ağacın dışında kalan tarayıcı adres çubuğu
        // ve dinamik web editörleri de gerçek geometrisiyle haritaya girebilir.
        let points = windows.flatMap { fieldSamplePoints($0.rect,display) }
        let sampleDeadline=now()+0.12
        var probes=0
        while !points.isEmpty && probes<8 && now()<sampleDeadline {
          let point=points[sampleIndex % points.count]; sampleIndex=(sampleIndex+1)%points.count; probes+=1
          if let entry=hitField(system,at:point) {
            sampled.removeAll { $0.rect==entry }
            sampled.append((entry,now())); add(entry)
          }
        }
        for entry in sampled { add(entry.rect) }
        guard let app, let window=element(attribute(app,"AXFocusedWindow")) ?? (attribute(app,"AXWindows") as? [AXUIElement])?.first else { return }
        foundWindow=true
        let deadline=now()+0.18
        var queue=[window], index=0
        while index<queue.count && now()<deadline && fields.count<32 {
          let node=queue[index]; index+=1; scanned+=1
          guard let role=attribute(node,"AXRole") as? String else { continue }
          if let type=fieldType(node,role), let rect=bounds(node), !rect.isEmpty {
            let center=CGPoint(x:rect.midX,y:rect.midY)
            guard display.contains(center) else { continue }
            if type>=3 {
              var hit: AXUIElement?
              guard rect.width<=240, rect.height<=100,
                AXUIElementCopyElementAtPosition(system,Float(center.x),Float(center.y),&hit) == .success,
                let hit, CFEqual(hit,node) else { continue }
            }
            if let entry=fieldRect(node,type,display:display) { add(entry) }
          } else if !["AXStaticText","AXButton","AXImage","AXMenuBar","AXScrollBar"].contains(role), queue.count<240,
            let children=attribute(node,"AXVisibleChildren") as? [AXUIElement] ?? attribute(node,"AXChildren") as? [AXUIElement] {
            queue.append(contentsOf:children.prefix(240-queue.count))
          }
        }
      }
      Thread.sleep(forTimeInterval: 0.25)
    }
  }
}
// Sadece dokunulan görünür öğeyi ve üst öğelerini sorgula; içerik okunmaz.
private func hitField(_ system: AXUIElement, at point: CGPoint) -> [Double]? {
  var hit: AXUIElement?
  guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &hit) == .success else { return nil }
  let display = CGDisplayBounds(CGMainDisplayID())
  var node = hit
  let deadline = now() + 0.12
  for _ in 0..<7 {
    guard now() < deadline, let item = node, let role = attribute(item, "AXRole") as? String else { return nil }
    if let type = fieldType(item, role), type <= 2, let rect = bounds(item), rect.contains(point) {
      return fieldRect(item, type, display: display)
    }
    // Sekme, düğme veya bağlantı tıklaması üst kapsayıcıdan klavye açmamalı.
    if ["AXButton", "AXRadioButton", "AXTab", "AXLink", "AXMenuItem", "AXWindow", "AXScrollBar"].contains(role) { return nil }
    node = element(attribute(item, "AXParent"))
  }
  return nil
}
private let probeSlot = DispatchSemaphore(value: 1)
func probeField(_ id: Int, at point: CGPoint) {
  guard probeSlot.wait(timeout: .now()) == .success else { return }
  DispatchQueue.global(qos: .userInitiated).async {
    defer { probeSlot.signal() }
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.04)
    if let rect = hitField(system, at: point) { reportEvent(["fieldProbe": id, "fieldRect": rect]) }
  }
}
// Odak ilk tıklamada değiştiyse gerçek alanı yeniden bul. Gerekirse bir kez daha dene.
func checkFocus(_ id: Int, at point: CGPoint) {
  DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.045) {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.04)
    for attempt in 0..<2 {
      var mapped = hitField(system, at: point)
      if mapped == nil, let node = element(attribute(system, "AXFocusedUIElement")),
         let role = attribute(node, "AXRole") as? String, let type = fieldType(node, role), type <= 2,
         let rect = bounds(node), rect.contains(point) {
        mapped = fieldRect(node, type, display: CGDisplayBounds(CGMainDisplayID()))
      }
      if let mapped { reportEvent(["fieldTap": id, "fieldType": Int(mapped[4]), "fieldRect": mapped]); return }
      if attempt == 0 { Thread.sleep(forTimeInterval: 0.10) }
    }
  }
}
