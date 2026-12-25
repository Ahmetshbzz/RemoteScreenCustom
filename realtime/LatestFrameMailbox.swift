import Foundation

// SCK bildirim kuyruğunda piksel/encoder işi yok. En fazla bir bekleyen
// örnek tut ve aynı anda yalnız bir drain zinciri planla.
final class LatestFrameMailbox<Element>: @unchecked Sendable {
  private let lock = NSLock()
  private var latest: Element?
  private var draining = false

  func publish(_ value: Element) -> Bool {
    lock.lock()
    latest = value
    let schedule = !draining
    draining = true
    lock.unlock()
    return schedule
  }
  func take() -> Element? {
    lock.lock()
    let value = latest
    latest = nil
    lock.unlock()
    return value
  }
  var hasPending: Bool {
    lock.lock()
    defer { lock.unlock() }
    return latest != nil
  }
  // Bir drain yalnız bir örnek işler; yeni örnek için kuyruğa yeniden girerek
  // giriş/ritim/ayar komutlarının araya girmesine olanak tanır.
  func finish() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    let again = latest != nil
    if !again { draining = false }
    return again
  }
}

enum FrameDamage: Equatable, Sendable {
  case unknown, none, minor, substantial

  static func classify(_ raw: Any?, width: Int, height: Int) -> FrameDamage {
    guard width > 0, height > 0, let raw else { return .unknown }
    let rects: [CGRect]
    if let value = raw as? [CGRect] { rects = value }
    else if let value = raw as? [NSValue] { rects = value.map(\.rectValue) }
    else { return .unknown }
    guard !rects.isEmpty else { return .none }
    // SCK'nin değişim metadatası yalnız girişin hızlı yolunda ve boş
    // rect'lerde kullanılır; normal durumda gerçek piksel karşılaştırması kalır.
    let threshold = max(384.0, Double(width * height) / 500.0)
    var area = 0.0
    for rect in rects.prefix(256) {
      guard rect.width.isFinite, rect.height.isFinite, rect.width >= 0, rect.height >= 0 else { return .unknown }
      area += Double(rect.width * rect.height)
      if area >= threshold { return .substantial }
    }
    return area == 0 ? .none : .minor
  }
}
