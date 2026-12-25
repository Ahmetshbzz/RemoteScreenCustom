// ScreenCaptureKit delivers real changes immediately. Only duplicate frames are
// paced here; keeping capture and input at 60 Hz preserves interaction latency.
struct FrameCadence {
  static let activeInterval = 1.0 / 60
  private(set) var idleFPS = 4
  private var idleInterval: Double { 1.0 / Double(idleFPS) }
  @discardableResult
  mutating func setIdleFPS(_ value: Int) -> Bool {
    guard [4, 6, 8, 10].contains(value) else { return false }
    idleFPS = value
    return true
  }
  static let activeTail = 0.25
  private(set) var suspended = false
  private var lastChange = -Double.infinity
  private var lastInput = -Double.infinity
  private var lastSubmit = -Double.infinity

  mutating func changed(at time: Double) { lastChange = time }
  mutating func interacted(at time: Double) { lastInput = time }
  mutating func submitted(at time: Double) { lastSubmit = time }
  mutating func suspend() { suspended = true }
  mutating func resume(at time: Double) {
    suspended = false
    interacted(at: time)
  }

  func isActive(at time: Double) -> Bool {
    !suspended && time - max(lastChange, lastInput) < Self.activeTail
  }
  mutating func shouldSubmitSample(at time: Double, meaningful: Bool, force: Bool) -> Bool {
    guard !suspended else { return false }
    if meaningful { changed(at: time) }
    // Tek bir ekran değişimi, özdeş kareleri yeniden 60 Hz'e çıkarmasın.
    // Girişten sonra küçük imleç ve yazı değişimlerini de hemen ilet.
    return force || meaningful || time - lastInput < Self.activeTail
      || time - lastSubmit >= idleInterval
  }

  func shouldRepeat(at time: Double, force: Bool) -> Bool {
    guard !suspended else { return false }
    if force { return true }
    let pendingInput = lastInput > lastSubmit
    let interval = pendingInput ? Self.activeInterval * 0.85 : idleInterval
    return time - lastChange > Self.activeInterval * 1.45
      && time - lastSubmit >= interval
  }
}
