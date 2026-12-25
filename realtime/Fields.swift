import AppKit
import ApplicationServices

// Field contents and selections are never read. Match button labels locally only.
private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}
private func elements(_ node: AXUIElement, _ key: String, limit: Int) -> [AXUIElement] {
  var list: CFArray?
  guard limit > 0,
    AXUIElementCopyAttributeValues(node, key as CFString, 0, limit, &list) == .success
  else { return [] }
  return list as? [AXUIElement] ?? []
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

// Yalnız rol, düzenlenebilirlik ve geometri. Klavye görünürlüğünü macOS belirlemez.
enum FieldGeometry {
  static func parts(_ raw: CGRect, behind cover: CGRect) -> [CGRect] {
    let c = raw.intersection(cover)
    guard !c.isNull && !c.isEmpty else { return [raw] }
    return [
      CGRect(x: raw.minX, y: raw.minY, width: raw.width, height: c.minY - raw.minY),
      CGRect(x: raw.minX, y: c.maxY, width: raw.width, height: raw.maxY - c.maxY),
      CGRect(x: raw.minX, y: c.minY, width: c.minX - raw.minX, height: c.height),
      CGRect(x: c.maxX, y: c.minY, width: raw.maxX - c.maxX, height: c.height),
    ].filter { $0.width >= 1 && $0.height >= 1 }
  }
  static func clip(_ rect: CGRect, role: String, window: CGRect) -> CGRect {
    var r = rect.intersection(window)
    // Bazı terminaller tüm pencereyi tek AXTextArea sayar; başlık/sekme şeridi metin değildir.
    if (role == "AXTextArea" || role == "AXGroup") && r.height > window.height * 0.70
      && r.minY < window.minY + 68
    {
      let top = min(window.maxY, window.minY + 68)
      r = r.intersection(
        CGRect(x: window.minX, y: top, width: window.width, height: window.maxY - top))
    }
    return r
  }
  static func wire(_ r: CGRect, _ type: Int, display: CGRect) -> [Double]? {
    let c = r.intersection(display)
    guard display.width > 0, display.height > 0, c.width >= 1, c.height >= 1, !c.isNull else {
      return nil
    }
    return [
      (c.minX - display.minX) / display.width, (c.minY - display.minY) / display.height,
      c.width / display.width, c.height / display.height, Double(type),
    ]
  }
}
struct FieldShape {
  let role: String, kind: Int?, rect: CGRect?
}
private let blockedRoles: Set<String> = [
  "AXButton", "AXTab", "AXTabButton", "AXRadioButton", "AXLink", "AXCheckBox",
  "AXMenuItem", "AXMenuButton", "AXPopUpButton", "AXDisclosureTriangle", "AXScrollBar", "AXSlider",
  "AXStepper", "AXTitleBar",
]
private let containers: Set<String> = [
  "AXWindow", "AXApplication",
]
private let textRoles: Set<String> = [
  "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField",
]

func fieldKeyboardKind(_ role: String, enabled: Bool?, editable: Bool?, secure: Bool = false)
  -> Int?
{
  guard textRoles.contains(role) || (role == "AXGroup" && editable == true) else {
    return blockedRoles.contains(role) ? 0 : nil
  }
  guard enabled != false && editable != false else { return 0 }
  return role == "AXSecureTextField" || secure ? 2 : 1
}
// Odaktaki eski editörü değil, dokunulan öğeyi ve sadece onun ebeveynlerini kullan.
func resolveField<Node>(
  _ initial: Node?, point: CGPoint, window: CGRect,
  shape: (Node) -> FieldShape?, parent: (Node) -> Node?
) -> (CGRect, Int)? {
  var node = initial
  for _ in 0..<8 {
    guard let n = node, let s = shape(n) else { break }
    if let kind = s.kind {
      guard let r = s.rect else { return nil }
      let rect = FieldGeometry.clip(r, role: s.role, window: window)
      if !rect.contains(point) || rect.isEmpty {
        // Kırpılmış terminal başlığındaki somut isabet metin değildir.
        if r.contains(point), s.role == "AXTextArea" || s.role == "AXGroup" {
          return (CGRect(x: point.x, y: point.y, width: 1, height: 1), 0)
        }
        return nil
      }
      if kind >= 3 && (rect.width > 240 || rect.height > 100) { return (rect, 0) }
      return (rect, kind)
    }
    // Araç çubuğu, görünüm veya grup metin-dışı bir kontrol olduğunun kanıtı değildir.
    // Chromium adres çubuğu ve dinamik editörler bazen ilk sorguda sadece kapsayıcı döndürür.
    if containers.contains(s.role) { break }
    node = parent(n)
  }
  return nil
}
private func shape(_ node: AXUIElement, role: String) -> FieldShape {
  var kind: Int?
  if role == "AXButton" {
    kind = 0
    let r = bounds(node)
    if let r, r.width <= 240, r.height <= 100, attribute(node, "AXEnabled") as? Bool != false {
      for key in ["AXTitle", "AXDescription", "AXHelp"] {
        if let label = attribute(node, key) as? String, let action = MicAction.match(label) {
          kind = action.rawValue
          break
        }
      }
    }
    return FieldShape(role: role, kind: kind, rect: r)
  } else if textRoles.contains(role) || role == "AXGroup" {
    let editable = attribute(node, "AXEditable") as? Bool
    if textRoles.contains(role) || editable == true {
      kind = fieldKeyboardKind(
        role, enabled: attribute(node, "AXEnabled") as? Bool, editable: editable,
        secure: (attribute(node, "AXSubrole") as? String) == "AXSecureTextField")
    }
  } else if blockedRoles.contains(role) {
    kind = 0
  }
  return FieldShape(role: role, kind: kind, rect: kind == nil ? nil : bounds(node))
}
private struct Window: Equatable {
  let id: Int, pid: pid_t, rect: CGRect, layer: Int
}
private func windows(on display: CGRect) -> [Window] {
  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  let rows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
  // Sadece geometri ve sahip kimliği; pencere adları kullanılmaz veya iletilmez.
  return Array(
    rows.compactMap { row -> Window? in
      guard let id = row[kCGWindowNumber as String] as? Int,
        let pid = row[kCGWindowOwnerPID as String] as? Int32,
        let layer = row[kCGWindowLayer as String] as? Int, layer >= 0,
        (row[kCGWindowAlpha as String] as? Double ?? 1) > 0.01,
        let b = row[kCGWindowBounds as String] as? [String: CGFloat],
        let x = b["X"], let y = b["Y"], let w = b["Width"], let h = b["Height"], w > 0, h > 0
      else { return nil }
      let r = CGRect(x: x, y: y, width: w, height: h)
      return r.intersects(display) ? Window(id: id, pid: pid, rect: r, layer: layer) : nil
    }.prefix(48))
}
private func owner(_ node: AXUIElement) -> pid_t {
  var pid: pid_t = -1
  AXUIElementGetPid(node, &pid)
  return pid
}
func matchingWindowBounds(_ ax: CGRect, _ cg: CGRect) -> Bool {
  abs(ax.minX - cg.minX) < 4 && abs(ax.minY - cg.minY) < 4 && abs(ax.width - cg.width) < 5
    && abs(ax.height - cg.height) < 5
}
private func windowOwnerMatches(_ node: AXUIElement, _ w: Window, requireWindow: Bool) -> Bool {
  if !requireWindow && owner(node) == w.pid { return true }
  // Electron alt sürecini yalnız gerçek AX pencere sahibi ve geometrisi kanıtlanırsa kabul et.
  // Alttaki aynı uygulamanın diğer penceresindeki odak da buradan geçemez.
  if let root = element(attribute(node, "AXWindow")), owner(root) == w.pid,
    let r = bounds(root)
  {
    return matchingWindowBounds(r, w.rect)
  }
  var parent: AXUIElement? = node
  let end = now() + 0.065
  for _ in 0..<8 {
    guard now() < end, let n = parent, let role = attribute(n, "AXRole") as? String else { break }
    if role == "AXWindow" {
      guard owner(n) == w.pid, let r = bounds(n) else { return false }
      return matchingWindowBounds(r, w.rect)
    }
    parent = element(attribute(n, "AXParent"))
  }
  return false
}
private func at(_ scope: AXUIElement, _ p: CGPoint, _ w: Window) -> (CGRect, Int, Window)? {
  var raw: AXUIElement?
  guard AXUIElementCopyElementAtPosition(scope, Float(p.x), Float(p.y), &raw) == .success,
    let hit = raw, windowOwnerMatches(hit, w, requireWindow: false)
  else { return nil }
  let end = now() + 0.09
  let result = resolveField(
    hit, point: p, window: w.rect,
    shape: { node in
      guard now() < end, let role = attribute(node, "AXRole") as? String else { return nil }
      return shape(node, role: role)
    }, parent: { element(attribute($0, "AXParent")) })
  return result.map { ($0.0, $0.1, w) }
}

private func pieces(
  _ raw: CGRect, for window: Window, display: CGRect, stack: [Window], cropSystemLayers: Bool = true
) -> [CGRect] {
  let clipped = raw.intersection(display).intersection(window.rect)
  guard !clipped.isEmpty && !clipped.isNull else { return [] }
  var available = [clipped]
  for front in stack.prefix(while: { $0.id != window.id }) {
    // Menü/gölge/şeffaf sistem katmanları tüm ekran dikdörtgeni taşıyabilir.
    // Katman-sıfır örtüşmelerini kırp; gerçek hit, diğer katmanlarda noktayı zaten doğrular.
    // Bazı sistem efektleri tüm ekranı kaplayan saydam bir yüzeydir; Dock ve açılır
    // menü gibi kısmi, görünür katmanları ise diğer pencereler gibi kırp.
    guard
      front.layer == 0 || (cropSystemLayers && front.layer <= 110 && !front.rect.contains(display))
    else {
      continue
    }
    available = Array(available.flatMap { FieldGeometry.parts($0, behind: front.rect) }.prefix(24))
    if available.isEmpty { break }
  }
  return available
}
private func topWindow(at p: CGPoint, stack: [Window]) -> Window? {
  stack.first { $0.layer == 0 && $0.rect.contains(p) }
}
private func normalized(
  _ rect: CGRect, _ kind: Int, window: Window, point: CGPoint, display: CGRect, stack: [Window],
  direct: Bool = false
) -> [Double]? {
  guard
    let r = pieces(rect, for: window, display: display, stack: stack, cropSystemLayers: !direct)
      .first(where: {
        $0.contains(point)
      })
  else { return nil }
  return FieldGeometry.wire(r, kind, display: display)
}
private func normalizedHit(
  _ system: AXUIElement, _ p: CGPoint, display: CGRect, stack: [Window], deep: Bool = false
) -> [Double]? {
  guard let window = topWindow(at: p, stack: stack) else { return nil }
  if let (rect, kind, _) = at(system, p, window) {
    // Doğrudan AX isabeti görünür noktayı doğrular; Dock'un saydam gölgesi bu kanıtı geçersiz kılamaz.
    return normalized(
      rect, kind, window: window, point: p, display: display, stack: stack, direct: true)
  }
  if deep {
    let app = AXUIElementCreateApplication(window.pid)
    AXUIElementSetMessagingTimeout(app, 0.035)
    if let (rect, kind, _) = at(app, p, window) {
      // Doğrudan AX isabeti görünür noktayı doğrular; Dock'un saydam gölgesi bu kanıtı geçersiz kılamaz.
      return normalized(
        rect, kind, window: window, point: p, display: display, stack: stack, direct: true)
    }
  }
  return nil
}
// Odak, yalnız belirsiz isabette ve dokunulan gerçek görünür pencereye ait düzenlenebilir alansa kullanılır.
func fieldResult(_ direct: [Double]?, focus: () -> [Double]?) -> [Double]? {
  if let direct { return direct }
  return focus()
}
func focusedTarget(_ s: FieldShape, point: CGPoint, window: CGRect, belongsToWindow: Bool) -> (
  CGRect, Int
)? {
  guard belongsToWindow, let kind = s.kind, kind == 1 || kind == 2, let r = s.rect else {
    return nil
  }
  let clipped = FieldGeometry.clip(r, role: s.role, window: window)
  guard !clipped.isEmpty, clipped.contains(point) else { return nil }
  return (clipped, kind)
}
private func focusBelongs(_ node: AXUIElement, app: AXUIElement, window: Window) -> Bool {
  if windowOwnerMatches(node, window, requireWindow: true) { return true }
  // AXWindow bağı olmayan Cocoa/WebKit editöründe aynı süreçteki gerçek odak penceresi de kanıttır.
  guard owner(node) == window.pid, owner(app) == window.pid,
    let root = element(attribute(app, "AXFocusedWindow")), owner(root) == window.pid,
    let r = bounds(root)
  else { return false }
  return matchingWindowBounds(r, window.rect)
}
private func focusedHit(_ system: AXUIElement, at p: CGPoint, display: CGRect, stack: [Window])
  -> [Double]?
{
  guard let w = topWindow(at: p, stack: stack),
    let app = element(attribute(system, "AXFocusedApplication")), owner(app) == w.pid,
    let node = element(attribute(system, "AXFocusedUIElement"))
      ?? element(attribute(app, "AXFocusedUIElement")),
    let role = attribute(node, "AXRole") as? String
  else { return nil }
  // AXWindow sahibi + gerçek geometrisi odak pencereyi doğrular; başlık/sekme kırpması korunur.
  let s = shape(node, role: role)
  guard
    let (rect, kind) = focusedTarget(
      s, point: p, window: w.rect,
      belongsToWindow: focusBelongs(node, app: app, window: w))
  else { return nil }
  return normalized(rect, kind, window: w, point: p, display: display, stack: stack)
}
private func focusedMap(_ system: AXUIElement, display: CGRect, stack: [Window]) -> [Double]? {
  guard let app = element(attribute(system, "AXFocusedApplication")),
    let node = element(attribute(system, "AXFocusedUIElement"))
      ?? element(attribute(app, "AXFocusedUIElement")),
    let role = attribute(node, "AXRole") as? String
  else { return nil }
  let s = shape(node, role: role)
  guard let kind = s.kind, kind == 1 || kind == 2, let r = s.rect,
    let w = stack.first(where: {
      $0.layer == 0 && $0.pid == owner(app) && focusBelongs(node, app: app, window: $0)
    })
  else { return nil }
  let rect = FieldGeometry.clip(r, role: s.role, window: w.rect)
  guard
    let visible = pieces(rect, for: w, display: display, stack: stack).max(by: {
      $0.width * $0.height < $1.width * $1.height
    })
  else { return nil }
  let point = CGPoint(x: visible.midX, y: visible.midY)
  guard let hitWindow = topWindow(at: point, stack: stack), hitWindow.id == w.id else { return nil }
  // Odak alanı tek başına engelleri geçemez: kesin düğme/sekme isabeti varsa haritaya ekleme.
  if let direct = normalizedHit(system, point, display: display, stack: stack) {
    return direct
  }
  return FieldGeometry.wire(visible, kind, display: display)
}

final class FieldEpoch: @unchecked Sendable {
  private let gate = NSCondition()
  private var epoch: UInt = 0, paused = false
  func read() -> UInt {
    gate.lock()
    defer { gate.unlock() }
    return epoch
  }
  func advance() {
    gate.lock()
    epoch &+= 1
    gate.unlock()
  }
  func suspend(_ flag: Bool) {
    gate.lock()
    if paused != flag {
      paused = flag
      epoch &+= 1
      gate.broadcast()
    }
    gate.unlock()
  }
  func awaitActive() -> UInt {
    gate.lock()
    defer { gate.unlock() }
    while paused { gate.wait() }
    return epoch
  }
}
private let fieldEpoch = FieldEpoch()
private let eventLock = NSLock()
func invalidateFieldMap() { fieldEpoch.advance() }
func setFieldScanningPaused(_ value: Bool) { fieldEpoch.suspend(value) }
func reportEvent(_ message: [String: Any]) {
  guard let json = try? JSONSerialization.data(withJSONObject: message) else { return }
  // Büyük harita ve eşzamanlı küçük sorgu yanıtı aynı JSON satırında karışmamalı.
  eventLock.lock()
  defer { eventLock.unlock() }
  try? FileHandle.standardError.write(contentsOf: Data("event:".utf8) + json + Data([10]))
}
// Her pencere kendi ilerleme imlecine sahip; kısa zaman bütçesi aynı ağaç başını tekrarlamaz.
private final class TreeWalk {
  let w: Window
  var queue = [AXUIElement](), index = 0, started = false
  var reopen = 0.0
  init(_ w: Window) { self.w = w }
  func next() -> AXUIElement? {
    if index >= queue.count {
      if started {
        started = false
        reopen = now() + 0.30
        queue = []
        index = 0
      }
      guard now() >= reopen else { return nil }
      let app = AXUIElementCreateApplication(w.pid)
      AXUIElementSetMessagingTimeout(app, 0.035)
      let roots = elements(app, "AXWindows", limit: 24)
      let root = roots.prefix(24).first { candidate in
        guard let r = bounds(candidate) else { return false }
        return matchingWindowBounds(r, w.rect)
      }
      guard let root else {
        reopen = now() + 0.50
        return nil
      }
      started = true
      queue = [root]
      index = 0
    }
    let node = queue[index]
    index += 1
    return node
  }
  func children(_ node: AXUIElement) {
    guard queue.count < 420 else { return }
    let cap = min(64, 420 - queue.count)
    let visible = elements(node, "AXVisibleChildren", limit: cap)
    queue.append(contentsOf: visible.isEmpty ? elements(node, "AXChildren", limit: cap) : visible)
  }
}
// Örnek konumları tahmin değil, gerçek isabet testi için kullanılır.
func fieldSamplePoints(_ r: CGRect, _ display: CGRect) -> [CGPoint] {
  let ys = [
    r.minY + 42, r.maxY - 60, r.minY + 58, r.maxY - 85, r.midY, r.minY + 82,
    r.minY + r.height * 0.65, r.maxY - 115,
  ]
  return [0.50, 0.28, 0.72].flatMap { x in ys.map { CGPoint(x: r.minX + r.width * x, y: $0) } }
    .filter { r.contains($0) && display.contains($0) }
}
func watchFields() {
  DispatchQueue.global(qos: .utility).async {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.035)
    var lastStack = [Window]()
    var lastDisplay = CGRect.null
    var lastEpoch: UInt = 0
    var walks = [TreeWalk]()
    var points = [CGPoint]()
    var probeIndex = 0
    var walkIndex = 0
    var cache = [(row: [Double], when: Double, window: Int)]()
    var lastRows = [[Double]]()
    var lastEmit = -1.0
    while true {
      let epoch = fieldEpoch.awaitActive()
      autoreleasepool {
        let display = CGDisplayBounds(CGMainDisplayID())
        let stack = windows(on: display)
        // Menü/gölge/Dock pencerelerinin geçici değişimi BFS durumunu sıfırlamasın.
        // Tüm yığın, yine de her an örtüşme kırpmasında kullanılır.
        let layout = Array(
          stack.filter { $0.layer == 0 && $0.rect.width >= 80 && $0.rect.height >= 80 }.prefix(12))
        if layout != lastStack || display != lastDisplay || lastEpoch != epoch {
          cache = []
          lastStack = layout
          lastDisplay = display
          lastEpoch = epoch
          walkIndex = 0
          probeIndex = 0
          let visible = layout.filter { w in
            !pieces(w.rect, for: w, display: display, stack: layout).isEmpty
          }.prefix(6)
          walks = visible.map(TreeWalk.init)
          let grids = visible.map { fieldSamplePoints($0.rect, display) }
          points = (0..<(grids.map(\.count).max() ?? 0)).flatMap { i in
            grids.compactMap { i < $0.count ? $0[i] : nil }
          }
        }
        let end = now() + 0.12
        cache.removeAll { now() - $0.when > ($0.row[4] == 0 || $0.row[4] >= 3 ? 1.0 : 2.4) }
        func rawRect(_ row: [Double]) -> CGRect {
          CGRect(
            x: display.minX + row[0] * display.width, y: display.minY + row[1] * display.height,
            width: row[2] * display.width, height: row[3] * display.height)
        }
        func add(_ row: [Double]?) {
          guard let row else { return }
          if row[4] == 0 && row[2] * display.width < 2 && row[3] * display.height < 2 { return }
          let rect = rawRect(row)
          let center = CGPoint(x: rect.midX, y: rect.midY)
          guard let owner = topWindow(at: center, stack: stack) else { return }
          cache.removeAll { $0.row == row && $0.window == owner.id }
          // Somut, daha yeni bir düzenlenebilir alanın altında artık kalmayan eski engeli temizle.
          if row[4] == 1 || row[4] == 2 {
            cache.removeAll {
              $0.window == owner.id && $0.row[4] == 0 && rect.contains(rawRect($0.row))
            }
          }
          cache.append((row, now(), owner.id))
          if cache.count > 128 { cache.removeFirst() }
        }
        func sample(_ p: CGPoint) {
          let row = normalizedHit(system, p, display: display, stack: stack)
          // AX zaman aşımı, daha önce doğrulanmış metin alanını hemen silmez; TTL yine işler.
          if let row {
            cache.removeAll { old in
              let a = old.row
              return a != row && rawRect(a).contains(p) && (a[4] >= 3 || (a[4] == 0 && row[4] > 0))
            }
          }
          add(row)
        }
        if cache.filter({ $0.row[4] == 1 || $0.row[4] == 2 }).count < 4 {
          add(focusedMap(system, display: display, stack: stack))
        }
        let sampleEnd = now() + 0.050
        // İndeks ileri giderken görünür yazı alanlarını tekrar isabetle doğrula.
        // Eski bir dikdörtgeni yalnız zaman damgasını yenileyerek yaşatma.
        let aging = cache.filter { $0.row[4] > 0 && now() - $0.when > 0.85 }.prefix(1)
        for hit in aging where now() < sampleEnd {
          let r = hit.row
          sample(
            CGPoint(
              x: display.minX + (r[0] + r[2] / 2) * display.width,
              y: display.minY + (r[1] + r[3] / 2) * display.height))
        }
        for _ in 0..<6 where !points.isEmpty {
          if now() >= sampleEnd { break }
          sample(points[probeIndex])
          probeIndex = (probeIndex + 1) % points.count
        }
        var missed = 0
        for _ in 0..<80 where !walks.isEmpty {
          if now() >= end || missed >= walks.count { break }
          let walk = walks[walkIndex]
          walkIndex = (walkIndex + 1) % walks.count
          guard let node = walk.next() else {
            missed += 1
            continue
          }
          missed = 0
          guard let role = attribute(node, "AXRole") as? String else { continue }
          let s = shape(node, role: role)
          if let kind = s.kind, let r = s.rect {
            for part in pieces(
              FieldGeometry.clip(r, role: role, window: walk.w.rect), for: walk.w, display: display,
              stack: stack
            ).prefix(3) {
              let p = CGPoint(x: part.midX, y: part.midY)
              // Ağaçtaki tahmini alanı değil, bu noktada gerçekten üstte olan öğenin geometrisini yayımla.
              sample(p)
            }
            if kind != 0 { continue }
          }
          if !blockedRoles.contains(role)
            && !["AXStaticText", "AXImage", "AXMenuBar", "AXRow", "AXCell"].contains(role)
          {
            walk.children(node)
          }
        }
        // Tıklama/taslak yerleşim değişimi sırasında eski tarama sonucunu yayınlama.
        let rows: [[Double]] =
          epoch == fieldEpoch.read()
          ? cache.flatMap { entry -> [[Double]] in
            // Geçici küçük menü, Dock veya açılır pencere eski doğrulanmış alanı örtebilir.
            // Yaşını yenilemeden her yayında canlı yığınla kes; tarama imlecini atma.
            guard let w = stack.first(where: { $0.id == entry.window }) else { return [] }
            return pieces(rawRect(entry.row), for: w, display: display, stack: stack).prefix(3)
              .compactMap {
                FieldGeometry.wire($0, Int(entry.row[4]), display: display)
              }
          }.sorted { $0.lexicographicallyPrecedes($1) } : []
        if rows != lastRows || now() - lastEmit >= 0.70 {
          reportEvent(["fields": rows])
          lastRows = rows
          lastEmit = now()
        }
      }
      Thread.sleep(forTimeInterval: 0.26)
    }
  }
}
private let probeSlot = DispatchSemaphore(value: 1)
private let tapSlots = DispatchSemaphore(value: 2)
func fieldMessage(_ name: String, _ id: Int, _ wire: [Double]?) -> [String: Any] {
  if let r = wire, r.count == 5, r[4] == 1 || r[4] == 2 {
    return [name: id, "fieldType": Int(r[4]), "fieldRect": r]
  }
  // -1: altyapı yanıt vermedi. 0: doğrulanmış metin-dışı öğe.
  return [name: id, "fieldType": wire == nil ? -1 : 0]
}
private func fieldReply(_ name: String, _ id: Int, _ wire: [Double]?) {
  reportEvent(fieldMessage(name, id, wire))
}
func probeField(_ id: Int, at point: CGPoint) {
  guard probeSlot.wait(timeout: .now()) == .success else { return }
  DispatchQueue.global(qos: .userInitiated).async {
    defer { probeSlot.signal() }
    let display = CGDisplayBounds(CGMainDisplayID())
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.035)
    fieldReply(
      "fieldProbe", id,
      normalizedHit(system, point, display: display, stack: windows(on: display), deep: true))
  }
}
private let tapSequence = FieldEpoch()
func checkFocus(_ id: Int, at point: CGPoint) {
  tapSequence.advance()
  let generation = tapSequence.read()
  guard tapSlots.wait(timeout: .now()) == .success else {
    fieldReply("fieldTap", id, nil)
    return
  }
  DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.025) {
    defer { tapSlots.signal() }
    let started = now()
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.035)
    var result: [Double]?
    for delay in [0.0, 0.075, 0.155] {
      guard generation == tapSequence.read() else { return }
      let gap = started + delay - now()
      if gap > 0 { Thread.sleep(forTimeInterval: gap) }
      let display = CGDisplayBounds(CGMainDisplayID())
      let stack = windows(on: display)
      // Gecikmeli AXFocus güncellemesi için ilk belirsiz isabeti kesin ret kabul etme.
      let hit = normalizedHit(system, point, display: display, stack: stack, deep: true)
      result = fieldResult(
        hit, focus: { focusedHit(system, at: point, display: display, stack: stack) })
      if result != nil { break }
    }
    guard generation == tapSequence.read() else { return }
    if let result, result[4] == 0 || result[4] >= 3 { invalidateFieldMap() }
    fieldReply("fieldTap", id, result)
  }
}
