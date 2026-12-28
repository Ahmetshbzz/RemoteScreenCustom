import Dispatch
import Foundation

// The capture queue is the only producer. VT completes on other threads.
// Record a missed submission atomically with the capacity check, so a
// completion cannot slip between a failed acquisition and its wake request.
final class EncoderSlots: @unchecked Sendable {
  private let lock = NSLock()
  private var available = 2
  private var waiting = false

  func acquire() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    waiting = available == 0
    guard !waiting else { return false }
    available -= 1
    return true
  }

  @discardableResult
  func release() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    available += 1
    let wake = waiting
    waiting = false
    return wake
  }
}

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
  // A terminal update does not imply continuous motion. Send the first one
  // immediately and retain the newest surface until the next 15 Hz slot.
  private static let localizedInterval = 4 * activeInterval
  private var lastLocalized = -Double.infinity
  private(set) var localizedPending = false
  private var lastChange = -Double.infinity
  private var lastInput = -Double.infinity
  private var typingUntil = -Double.infinity
  private var typingBurstUntil = -Double.infinity
  private var scrollingUntil = -Double.infinity
  private var deferDuplicatesUntil = -Double.infinity
  private var lastSubmit = -Double.infinity
  private var lastEncode = -Double.infinity
  // Başarılı kodlama kabulüne kadar en son bekleyen gerçek görüntüyü koru.
  // Yeni compositor örneği eskisinin yerine geçer; eski tekrar onu silemez.
  private(set) var latestGeneration: UInt64 = 0
  private(set) var pendingGeneration: UInt64?

  // One early inter frame lets the encoder refine text after scrolling.
  // A single change, blinking caret or a slow clock must stay at idle cost.
  private static let motionGap = 0.075
  // A bitrate-limited zoom needs a little more bit budget for sharp text.
  var focused = false
  private var settleDelay: Double { focused ? 0.075 : 3 * Self.activeInterval }
  private var motionRun = 0
  private var changedGeneration: UInt64?
  private mutating func changed(at time: Double) {
    motionRun = time - lastChange < Self.motionGap ? min(3, motionRun + 1) : 1
    changedGeneration = latestGeneration
    lastChange = time
  }
  mutating func interacted(at time: Double) { lastInput = max(lastInput, time) }
  // Leave the encoder free for the first changed frame after a key or tap.
  // Never postpone a new sample, encoder retry or requested keyframe.
  mutating func willPostInput(at time: Double, keyboard: Bool = false, scrolling: Bool = false) {
    if keyboard {
      typingUntil = max(typingUntil, time + 0.40)
      typingBurstUntil = max(typingBurstUntil, time + 0.10)
    }
    if scrolling {
      scrollingUntil = max(scrollingUntil, time + 0.12)
      typingUntil = -Double.infinity
    } else {
      scrollingUntil = -Double.infinity
    }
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
  mutating func discardLatest() {
    lastLocalized = -Double.infinity
    localizedPending = false
    pendingGeneration = nil
    motionRun = 0
    changedGeneration = nil
  }
  mutating func submitted(at time: Double, generation: UInt64?) {
    // A typing refresh, requested keyframe or already repeated surface
    // also pays for the refinement. Never send a second one for that run.
    if generation == nil || generation != changedGeneration { motionRun = 0 }
    if localizedPending {
      lastLocalized = time
      localizedPending = false
    }
    lastSubmit = time
    lastEncode = time
    if let generation, pendingGeneration == generation { pendingGeneration = nil }
  }
  mutating func suspend() {
    typingUntil = -Double.infinity
    typingBurstUntil = -Double.infinity
    scrollingUntil = -Double.infinity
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
  mutating func shouldSubmitSample(at time: Double, meaningful: Bool, force: Bool, localized: Bool = false) -> Bool {
    latestGeneration &+= 1
    guard !suspended else { return false }
    if meaningful { changed(at: time) }
    if localized { localizedPending = true }
    // Tek bir ekran değişimi, özdeş kareleri yeniden 60 Hz'e çıkarmasın.
    // Girişten sonra küçük imleç ve yazı değişimlerini de hemen ilet.
    let wanted = force || meaningful || hasRecentInput(at: time)
      || (localizedPending && time >= lastLocalized + Self.localizedInterval)
      || time - lastSubmit >= idleInterval || pendingGeneration != nil
    if wanted { pendingGeneration = latestGeneration }
    return wanted
  }

  // The timer and the submission gate share a deadline. New SCK samples
  // still bypass this timer, including while waiting for an idle heartbeat.
  func nextRepeat(at time: Double, force: Bool, minimumInterval: Double = 0) -> Double? {
    guard !suspended else { return nil }
    let ready = max(time, lastEncode + minimumInterval)
    if force { return ready }
    // Kodlayıcı doluysa veya HEVC hız sınırı ilk değişimi engellediyse,
    // başka bir compositor bildirimi gelmese bile bir sonraki aktif tikte dene.
    if pendingGeneration != nil { return max(ready, lastSubmit + Self.activeInterval * 0.85) }
    // Small text updates can otherwise be separated by a full idle interval.
    // Keep the decoder fed briefly between keystrokes, at most 30 repeats/s.
    let earliest = max(ready, deferDuplicatesUntil)
    // Two fast repeats after a key, then 10 Hz while waiting for the
    // next keystroke. Scrolling needs only real changes and the settle frame.
    let burst = max(earliest, lastSubmit + 1.9 * Self.activeInterval)
    let typing = burst < typingBurstUntil ? burst : max(earliest, lastSubmit + 0.1)
    if typing < typingUntil && time >= scrollingUntil { return typing }
    let pendingInput = lastInput > lastSubmit && time >= scrollingUntil
    let quietInterval = motionRun >= 3 ? min(settleDelay, idleInterval) : idleInterval
    let interval = pendingInput ? Self.activeInterval * 0.85 : quietInterval
    let normal = max(earliest, lastChange + Self.activeInterval * 1.45, lastSubmit + interval)
    if localizedPending {
      return min(normal, max(ready, lastLocalized + Self.localizedInterval))
    }
    return normal
  }

  func shouldRepeat(at time: Double, force: Bool, minimumInterval: Double = 0) -> Bool {
    nextRepeat(at: time, force: force, minimumInterval: minimumInterval) == time
  }
}

// All calls, including the timer handler, run on the serial capture queue.
// During motion keep an already scheduled earlier wake instead of rearming
// for every decoded surface. The handler rechecks the latest deadline.
final class FramePacer {
  private let timer: DispatchSourceTimer
  private var scheduled: Double?

  init(queue: DispatchQueue, tick: @escaping () -> Void) {
    timer = DispatchSource.makeTimerSource(queue: queue)
    timer.setEventHandler { [weak self] in
      guard let self, self.scheduled != nil else { return }
      self.scheduled = nil
      tick()
    }
    timer.resume()
  }

  func schedule(_ deadline: Double?, at time: Double) {
    guard let deadline else {
      if scheduled != nil { timer.schedule(deadline: .distantFuture) }
      scheduled = nil
      return
    }
    if let scheduled, scheduled <= deadline { return }
    scheduled = deadline
    // A full encoder or a pending mailbox must never turn into a busy loop.
    let delay = deadline > time ? max(deadline - time, 0.001) : FrameCadence.activeInterval
    timer.schedule(deadline: .now() + delay, leeway: .milliseconds(delay > 0.08 ? 2 : 1))
  }
  deinit { timer.cancel() }
}
