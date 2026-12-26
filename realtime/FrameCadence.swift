// ScreenCaptureKit delivers real changes immediately. Only duplicate frames are
// paced here; keeping capture and input at 60 Hz preserves interaction latency.
struct FrameCadence {
  static let activeInterval = 1.0 / 60
  private(set) var idleFPS = 4
  private var idleInterval: Double { 1.0 / Double(idleFPS) }
  @discardableResult
  mutating func setIdleFPS(_ value: Int) -> Bool {
    guard [2, 4, 6, 8, 10].contains(value) else { return false }
    idleFPS = value
    return true
  }
  static let activeTail = 0.25
  private(set) var suspended = false
  private var lastChange = -Double.infinity
  private var lastInput = -Double.infinity
  private var typingUntil = -Double.infinity
  private var deferDuplicatesUntil = -Double.infinity
  private var lastSubmit = -Double.infinity
  private var lastEncode = -Double.infinity
  // Başarılı kodlama kabulüne kadar en son bekleyen gerçek görüntüyü koru.
  // Yeni compositor örneği eskisinin yerine geçer; eski tekrar onu silemez.
  private(set) var latestGeneration: UInt64 = 0
  private(set) var pendingGeneration: UInt64?

  private mutating func changed(at time: Double) { lastChange = time }
  mutating func interacted(at time: Double) { lastInput = max(lastInput, time) }
  // Leave the encoder free for the first changed frame after a key or tap.
  // Never postpone a new sample, encoder retry or requested keyframe.
  mutating func willPostInput(at time: Double, keyboard: Bool = false) {
    if keyboard { typingUntil = max(typingUntil, time + 0.40) }
    interacted(at: time)
    deferDuplicatesUntil = max(deferDuplicatesUntil, time + 2 * Self.activeInterval)
  }
  func hasRecentInput(at time: Double) -> Bool {
    !suspended && (time - lastInput < Self.activeTail || time < typingUntil) && time >= lastInput
  }
  func canEncode(at time: Double, minimumInterval: Double) -> Bool {
    time - lastEncode >= minimumInterval
  }
  mutating func resetEncoder() { lastEncode = -Double.infinity }
  mutating func discardLatest() { pendingGeneration = nil }
  mutating func submitted(at time: Double, generation: UInt64?) {
    lastSubmit = time
    lastEncode = time
    if let generation, pendingGeneration == generation { pendingGeneration = nil }
  }
  mutating func suspend() {
    typingUntil = -Double.infinity
    suspended = true
    discardLatest()
  }
  mutating func resume(at time: Double) {
    suspended = false
    interacted(at: time)
  }

  func isActive(at time: Double) -> Bool {
    !suspended && (time < typingUntil || time - max(lastChange, lastInput) < Self.activeTail)
  }
  mutating func shouldSubmitSample(at time: Double, meaningful: Bool, force: Bool) -> Bool {
    latestGeneration &+= 1
    guard !suspended else { return false }
    if meaningful { changed(at: time) }
    // Tek bir ekran değişimi, özdeş kareleri yeniden 60 Hz'e çıkarmasın.
    // Girişten sonra küçük imleç ve yazı değişimlerini de hemen ilet.
    let wanted = force || meaningful || hasRecentInput(at: time)
      || time - lastSubmit >= idleInterval || pendingGeneration != nil
    if wanted { pendingGeneration = latestGeneration }
    return wanted
  }

  func shouldRepeat(at time: Double, force: Bool) -> Bool {
    guard !suspended else { return false }
    if force { return true }
    // Kodlayıcı doluysa veya HEVC hız sınırı ilk değişimi engellediyse,
    // başka bir compositor bildirimi gelmese bile bir sonraki aktif tikte dene.
    if pendingGeneration != nil { return time - lastSubmit >= Self.activeInterval * 0.85 }
    guard time >= deferDuplicatesUntil else { return false }
    // Small text updates can otherwise be separated by a full idle interval.
    // Keep the decoder fed briefly between keystrokes, at most 30 repeats/s.
    if time < typingUntil { return time - lastSubmit >= 1.9 * Self.activeInterval }
    let pendingInput = lastInput > lastSubmit
    let interval = pendingInput ? Self.activeInterval * 0.85 : idleInterval
    return time - lastChange > Self.activeInterval * 1.45
      && time - lastSubmit >= interval
  }
}
