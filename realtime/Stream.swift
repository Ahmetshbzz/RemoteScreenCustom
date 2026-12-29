import AppKit
import ScreenCaptureKit
import VideoToolbox

func check(_ code: OSStatus) throws {
  if code != noErr { throw NSError(domain: "VideoToolbox", code: Int(code)) }
}
func now() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }
extension Data {
  mutating func word(_ n: Int) {
    var be = UInt32(truncatingIfNeeded: n).bigEndian
    Swift.withUnsafeBytes(of: &be) { append(contentsOf: $0) }
  }
}

// Length prefix, capture age / encoder latency in us, encoder mode, PTS in us,
// capture drops, then one Annex B access unit.
func packet(_ sample: CMSampleBuffer, _ start: Double, _ hardware: Bool, _ drops: Int, _ age: Int, idle: Bool = false, focused: Bool = false)
  -> Data?
{
  guard let block = sample.dataBuffer, let format = sample.formatDescription else { return nil }
  let pts = sample.presentationTimeStamp.seconds
  var data = Data(capacity: CMBlockBufferGetDataLength(block) + 256)
  data.word(0)
  data.word(age)
  data.word(Int((now() - start) * 1e6))
  let hevc = CMFormatDescriptionGetMediaSubType(format) == kCMVideoCodecType_HEVC
  let attachments =
    CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[String: Any]]
  let key = attachments?.first?[kCMSampleAttachmentKey_NotSync as String] as? Bool != true
  // Flag bits: hardware, HEVC, independently decodable frame, idle cadence, focused encoding.
  data.word((hardware ? 1 : 0) | (hevc ? 2 : 0) | (key ? 4 : 0) | (idle ? 8 : 0) | (focused ? 16 : 0))
  data.word(Int(pts * 1e6))
  data.word(drops)
  if key {
    for index in 0..<(hevc ? 3 : 2) {
      var p: UnsafePointer<UInt8>?
      var size = 0
      let status = hevc
        ? CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(
          format, parameterSetIndex: index, parameterSetPointerOut: &p, parameterSetSizeOut: &size,
          parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil)
        : CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
          format, parameterSetIndex: index, parameterSetPointerOut: &p, parameterSetSizeOut: &size,
          parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil)
      guard status == 0, let p
      else { return nil }
      data.word(1)
      data.append(p, count: size)
    }
  }
  var ptr: UnsafeMutablePointer<Int8>?
  var length = 0
  var contiguous = 0
  guard
    CMBlockBufferGetDataPointer(
      block, atOffset: 0, lengthAtOffsetOut: &contiguous, totalLengthOut: &length,
      dataPointerOut: &ptr) == 0, contiguous == length, let ptr
  else { return nil }
  let base = UnsafeRawPointer(ptr)
  var offset = 0
  while offset + 4 <= length {
    let n = Int(UInt32(bigEndian: base.loadUnaligned(fromByteOffset: offset, as: UInt32.self)))
    offset += 4
    guard n > 0, n <= length - offset else { return nil }
    data.word(1)
    data.append(base.advanced(by: offset).assumingMemoryBound(to: UInt8.self), count: n)
    offset += n
  }
  var size = UInt32(data.count - 4).bigEndian
  withUnsafeBytes(of: &size) { data.replaceSubrange(0..<4, with: $0) }
  return data
}

final class Capture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  let queue = DispatchQueue(label: "capture", qos: .userInteractive)
  private let sampleQueue = DispatchQueue(label: "capture.delivery", qos: .userInteractive)
  private struct DeliveredFrame {
    let sample: CMSampleBuffer
    let stamp: Double
    let callbackAt: Double
    let damage: FrameDamage
  }
  private let mailbox = LatestFrameMailbox<DeliveredFrame>()
  private var skippedStale = false
  private let slots = EncoderSlots()
  var session: VTCompressionSession?
  var stream: SCStream!
  var force = true, hardware = false
  var wantsHEVC = false
  var hevcLevel93 = false
  private var encodeInterval = 0.0
  private var activeFPS = 0
  var quality = 5
  private let focusFilter = FocusFilter()
  private var focusRegion: FocusRegion?
  func setFocus(_ region: FocusRegion?) {
    queue.async {
      guard region != self.focusRegion else { return }
      let restoring = self.focusRegion != nil
      self.focusRegion = region
      if region == nil { self.focusFilter.reset() }
      // Moving or leaving the viewport must restore the newly visible area
      // even on a static screen. Do not request a large IDR for this.
      if restoring && self.budget < 100, let latest = self.latest, !self.mailbox.hasPending {
        self.submit(latest, newSample: self.cadence.pendingGeneration == latest.generation)
        self.scheduleRepeat()
      }
    }
  }
  var budget = 100
  var nominalRate = 0
  func adjustBudget(_ percent: Int) {
    queue.sync {
      guard let session, (45...100).contains(percent) else { return }
      if VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate,
        value: (nominalRate * percent / 100) as CFNumber) == noErr {
        budget = percent
        if percent == 100 { focusFilter.reset() }
      }
    }
  }
  var drops = 0
  private struct CapturedFrame {
    let sample: CMSampleBuffer
    let stamp: Double
    let generation: UInt64
  }
  private var latest: CapturedFrame?
  func noteInput(at time: Double, keyboard: Bool, scrolling: Bool) {
    queue.async {
      self.cadence.willPostInput(at: time, keyboard: keyboard, scrolling: scrolling)
      self.scheduleRepeat()
    }
  }
  var cadence = FrameCadence()
  let motion = FrameMotion()
  var activeSize: CGSize = .zero
  private lazy var pacer = FramePacer(queue: queue) { [weak self] in self?.repeatFrame() }
  #if CAPTURE_LATENCY_TRACE
  private var latencyTrace: CaptureLatencyTrace?
  func beginLatencyProbe(_ id: Int, receivedAt: Double, postStartedAt: Double) {
    queue.async {
      guard !self.cadence.suspended else { return }
      self.latencyTrace = CaptureLatencyTrace(id: id, receivedAt: receivedAt, postStartedAt: postStartedAt)
    }
  }
  func latencyProbePosted(_ id: Int, at time: Double) {
    queue.async {
      guard let trace = self.latencyTrace, trace.id == id,
        let event = trace.event("posted", at: time) else { return }
      reportEvent(event.wire)
    }
  }
  private func expireLatencyProbe() {
    if let trace = latencyTrace, now() - trace.receivedAt > CaptureLatencyTrace.limit {
      latencyTrace = nil
      reportEvent(trace.timeout.wire)
    }
  }
  #endif
  func refresh() {
    force = true
    if let latest, !mailbox.hasPending { submit(latest, newSample: cadence.pendingGeneration == latest.generation) }
    scheduleRepeat()
  }
  let display: SCDisplay
  init(_ display: SCDisplay) { self.display = display }
  static func encoder(_ width: Int, _ height: Int, _ fps: Int, _ rate: Int, _ hw: Bool, hevc: Bool = false) throws
    -> VTCompressionSession
  {
    var vt: VTCompressionSession?
    var spec: [CFString: Any] =
      hw
      ? [
        kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true,
        kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true,
      ] : [kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: false]
    if hevc { spec.removeValue(forKey: kVTVideoEncoderSpecification_EnableLowLatencyRateControl) }
    try check(
      VTCompressionSessionCreate(
        allocator: nil, width: Int32(width), height: Int32(height),
        codecType: hevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264, encoderSpecification: spec as CFDictionary,
        imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil,
        compressionSessionOut: &vt))
    guard let vt else { throw POSIXError(.EIO) }
    let props: [CFString: Any] = [
      kVTCompressionPropertyKey_RealTime: true,
      kVTCompressionPropertyKey_AllowFrameReordering: false,
      kVTCompressionPropertyKey_ProfileLevel: hevc ? kVTProfileLevel_HEVC_Main_AutoLevel : hw
        ? kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel
        : kVTProfileLevel_H264_Baseline_AutoLevel,
      kVTCompressionPropertyKey_AverageBitRate: rate,
      kVTCompressionPropertyKey_ExpectedFrameRate: fps,
      kVTCompressionPropertyKey_MaxKeyFrameInterval: fps,
      // Tam hızda kare sınırı bir saniyedir. Durgun ekranda büyük IDR paketlerini seyrekleştir.
      kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration: 4,
    ]
    try check(VTSessionSetProperties(vt, propertyDictionary: props as CFDictionary))
    VTSessionSetProperty(
      vt, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: 1 as CFNumber)
    VTSessionSetProperty(
      vt, key: kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality,
      value: hw && width >= 1920 ? kCFBooleanFalse : kCFBooleanTrue)
    try check(VTCompressionSessionPrepareToEncodeFrames(vt))
    return vt
  }
  func configure(_ level: Int) async throws {
    // Real display updates retain 60 Hz; idle duplicate frame pacing is independent.
    var (w, h, fps, rate) = [
      (768, 480, 60, 2_000_000), (1024, 640, 60, 3_500_000), (1280, 800, 60, 5_500_000),
      (1280, 800, 60, 7_000_000), (1600, 1000, 60, 9_500_000), (2048, 1280, 60, 18_000_000),
    ][level]
    if wantsHEVC && hevcLevel93 {
      // Main tier 3.1: çözünürlük ve gerçek kare hızı birlikte sınırlanır.
      w = min(w, 1200); h = min(h, 750); fps = 30; rate = min(rate, 6_000_000)
    }
    let nativeWidth = CGDisplayCopyDisplayMode(display.displayID)?.pixelWidth ?? display.width
    let scale = min(
      Double(min(w, nativeWidth)) / Double(display.width), Double(h) / Double(display.height))
    let conf = SCStreamConfiguration()
    conf.width = Int(Double(display.width) * scale / 2) * 2
    conf.height = Int(Double(display.height) * scale / 2) * 2
    conf.minimumFrameInterval = CMTime(value: 1, timescale: Int32(fps))
    // Son kare ve en çok iki VT gönderimi yüzey tutabilir; SCK teslimine iki ek yüzey bırak.
    conf.queueDepth = 5
    conf.showsCursor = true
    conf.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    let canUseHardware = !CommandLine.arguments.contains("--software")
    let hevcRate = rate * 75 / 100
    let h265 = wantsHEVC && canUseHardware
      ? try? Self.encoder(conf.width, conf.height, fps, hevcRate * budget / 100, true, hevc: true)
      : nil
    let accelerated = h265 ?? (canUseHardware
      ? try? Self.encoder(conf.width, conf.height, fps, rate * budget / 100, true) : nil)
    let next = try accelerated ?? Self.encoder(conf.width, conf.height, fps, rate * budget / 100, false)
    nominalRate = h265 == nil ? rate : hevcRate
    wantsHEVC = h265 != nil
    quality = level
    // A codec or bitrate change at the same size must not interrupt capture.
    let nextSize = CGSize(width: conf.width, height: conf.height)
    let current = queue.sync { (activeSize, activeFPS) }
    let resized = current.0 != nextSize
    if stream != nil && (resized || current.1 != fps) { try await stream.updateConfiguration(conf) }
    queue.sync {
      activeFPS = fps
      activeSize = nextSize
      skippedStale = false
      if let old = session { VTCompressionSessionInvalidate(old) }
      if resized { latest = nil; cadence.discardLatest(); motion.reset() }
      session = next
      encodeInterval = wantsHEVC && hevcLevel93 ? 1.0 / 30 : 0
      cadence.resetEncoder()
      hardware = accelerated != nil
      refresh()
    }
    if stream == nil {
      stream = SCStream(
        filter: SCContentFilter(display: display, excludingWindows: []), configuration: conf,
        delegate: self)
      try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: sampleQueue)
      try await stream.startCapture()
    }
  }
  func scheduleRepeat() {
    let time = now()
    let deadline = latest == nil ? nil : cadence.nextRepeat(at: time,
      force: force, minimumInterval: encodeInterval)
    pacer.schedule(deadline, at: time)
  }
  private func repeatFrame() {
    #if CAPTURE_LATENCY_TRACE
    expireLatencyProbe()
    #endif
    if let latest, !mailbox.hasPending, cadence.shouldRepeat(at: now(), force: force, minimumInterval: encodeInterval) {
      submit(latest, newSample: cadence.pendingGeneration == latest.generation)
    }
    scheduleRepeat()
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    if !CGPreflightScreenCaptureAccess() || !AXIsProcessTrusted() { exit(2) }
    exit(3)
  }
  func stream(
    _ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType
  ) {
    let callbackAt = now()
    guard type == .screen, let image = sample.imageBuffer,
      let a = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]], let metadata = a.first,
      metadata[.status] as? Int == SCFrameStatus.complete.rawValue
    else { return }
    let displayTime = metadata[.displayTime] as? UInt64 ?? mach_absolute_time()
    let frame = DeliveredFrame(sample: sample,
      stamp: CMClockMakeHostTimeFromSystemUnits(displayTime).seconds,
      callbackAt: callbackAt,
      damage: FrameDamage.classify(metadata[.dirtyRects],
        width: CVPixelBufferGetWidth(image), height: CVPixelBufferGetHeight(image)))
    if mailbox.publish(frame) { queue.async { [weak self] in self?.drainLatest() } }
  }
  private func drainLatest() {
    // Bir işçi görevi bir örnek; yeni girişler ve pacer sırada aç kalmasın.
    defer { if mailbox.finish() { queue.async { [weak self] in self?.drainLatest() } } }
    guard let delivery = mailbox.take(), let image = delivery.sample.imageBuffer,
      CVPixelBufferGetWidth(image) == Int(activeSize.width),
      CVPixelBufferGetHeight(image) == Int(activeSize.height)
    else { return }
    let workStartedAt = now()
    let fastInput = cadence.hasRecentInput(at: workStartedAt)
    // Giriş sonrasında küçük değişiklikler dahil her gerçek kare gönderilir.
    // GPU yüzeyini CPU'ya kilitleyerek ilk etkileşim karesini geciktirme.
    // Giriş yokken normal piksel kapısı düşük boşta FPS'i korur.
    let changed = !cadence.suspended && (fastInput
      ? delivery.damage == .substantial
      : motion.changed(image))
    let observedAt = now()
    let localized = !fastInput && !cadence.suspended && motion.localizedChange
    let wanted = cadence.shouldSubmitSample(at: observedAt, meaningful: changed, force: force,
      localized: localized)
    let frame = CapturedFrame(sample: delivery.sample, stamp: delivery.stamp,
      generation: cadence.latestGeneration)
    latest = frame
    #if CAPTURE_LATENCY_TRACE
    // Hızlı yolda dirty rect mevcut değilse ilk post-input tam kare adaydır;
    // gerçek renk değişimini tarayıcı PTS üzerinden ayrıca doğrular.
    let traceCandidate = changed || (fastInput && delivery.damage == .unknown)
    if traceCandidate, let event = latencyTrace?.changed(stamp: frame.stamp,
      observedAt: observedAt, generation: frame.generation,
      callbackAt: delivery.callbackAt, workStartedAt: workStartedAt) {
      reportEvent(event.wire)
    }
    #endif
    guard wanted else {
      // A single late update may be the final SCK callback for this window.
      if localized { scheduleRepeat() }
      return
    }
    defer { scheduleRepeat() }
    // İşçi gecikirken yeni görüntü birikmişse eskiyi atla. Bir defadan fazla
    // art arda atlama: sürekli yükte bile en güncel mevcut kare ilerlesin.
    if !skippedStale && mailbox.hasPending && observedAt - frame.stamp > 0.100 {
      skippedStale = true
      drops += 1
      return
    }
    skippedStale = false
    submit(frame, newSample: true)
  }
  // A completion can beat the safety timer by a full frame. Read the
  // current generation on the capture queue, never retain an old surface.
  private func encoderReady() {
    guard !cadence.suspended, let latest, !mailbox.hasPending else { return }
    let pending = cadence.pendingGeneration == latest.generation
    guard pending || force else { return }
    submit(latest, newSample: pending)
    scheduleRepeat()
  }
  private func submit(_ frame: CapturedFrame, newSample: Bool) {
    guard !cadence.suspended, let image = frame.sample.imageBuffer, let session else { return }
    let start = now()
    guard cadence.canEncode(at: start, minimumInterval: encodeInterval) else { return }
    guard slots.acquire() else {
      drops += 1
      return
    }
    let filtered = budget < 100 && hardware
      ? focusRegion.flatMap { focusFilter.render(image, region: $0) } : nil
    let focused = filtered != nil
    let options = force ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    // Gerçek örneğin yeniden denenmesindeki bekleme yakalama yaşına dahildir.
    // Eski, bilinçli heartbeat tekrarlarında yaş 0 olarak kalır.
    let age = (newSample || cadence.localizedPending) ? Int(max(0, start - frame.stamp) * 1e6) : 0
    let idle = !cadence.isActive(at: start)
    #if CAPTURE_LATENCY_TRACE
    let trace = latencyTrace.flatMap { $0.canTrace(generation: frame.generation, now: start) ? $0 : nil }
    #endif
    // Live frames and repeated idle frames must share one clock. Mixing the
    // ScreenCaptureKit stamp with the host clock makes the phone drop frames
    // and the displayed rate falls into the single digits.
    let code = VTCompressionSessionEncodeFrame(
      session, imageBuffer: filtered ?? image,
      presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
      duration: .invalid, frameProperties: options, infoFlagsOut: nil
    ) { [weak self, slots, hardware, drops] code, _, encoded in
      defer {
        if slots.release() {
          self?.queue.async { [weak self] in self?.encoderReady() }
        }
      }
      #if CAPTURE_LATENCY_TRACE
      let callbackAt = now()
      #endif
      guard code == 0, let encoded, let data = packet(encoded, start, hardware, drops, age, idle: idle, focused: focused) else {
        return
      }
      do { try FileHandle.standardOutput.write(contentsOf: data) } catch { return }
      #if CAPTURE_LATENCY_TRACE
      if let trace, let event = trace.encoded(at: callbackAt, writtenAt: now(),
        pts: UInt32(truncatingIfNeeded: Int(encoded.presentationTimeStamp.seconds * 1e6))) {
        self?.queue.async { [weak self] in
          guard let self, let active = self.latencyTrace, active.id == trace.id,
            active.receivedAt == trace.receivedAt else { return }
          self.latencyTrace = nil
          reportEvent(event.wire)
        }
      }
      #endif
    }
    if code == noErr {
      force = false
      // Aralık ve pending yalnız VideoToolbox kabul ettikten sonra ilerler.
      cadence.focused = focused
      cadence.submitted(at: start, generation: newSample ? frame.generation : nil)
      #if CAPTURE_LATENCY_TRACE
      if let trace, !trace.submissionReported, let event = trace.event("submitted", at: start) {
        latencyTrace?.submissionReported = true
        reportEvent(event.wire)
      }
      #endif
    } else {
      slots.release()
      drops += 1
      force = true
    }
  }
}
#if !CADENCE_TEST
@main struct Main {
  static func main() async {
    do { try await run() } catch {
      if !CGPreflightScreenCaptureAccess() ||
          (!CommandLine.arguments.contains("--bench") && !AXIsProcessTrusted()) { exit(2) }
      fputs("Capture configuration failed\n", stderr)
      exit(3)
    }
  }
  @MainActor static func run() async throws {
    signal(SIGPIPE, SIG_IGN)
    if let op = CommandLine.arguments.dropFirst().first,
      ["--selection", "--copy", "--paste"].contains(op)
    {
      exit(transferClipboard(op) ? 0 : 2)
    }
    let bench = CommandLine.arguments.contains("--bench")
    // After login the display and TCC grants can lag the panel for a few seconds.
    var ready = CGPreflightScreenCaptureAccess() && (bench || AXIsProcessTrusted())
    var permissionWaits = 0
    if !ready && !bench { reportEvent(["permissionPending": true]) }
    while !ready && permissionWaits < 40 {
      try await Task.sleep(for: .milliseconds(500))
      ready = CGPreflightScreenCaptureAccess() && (bench || AXIsProcessTrusted())
      permissionWaits += 1
    }
    guard ready else {
      fputs("Screen Recording / Accessibility permission required\n", stderr)
      exit(2)
    }
    var display: SCDisplay?
    for _ in 0..<20 {
      let content = try await SCShareableContent.excludingDesktopWindows(
        false, onScreenWindowsOnly: true)
      display = content.displays.first(where: { $0.displayID == CGMainDisplayID() })
      if display != nil { break }
      try await Task.sleep(for: .milliseconds(500))
    }
    guard let display else { exit(3) }
    let capture = Capture(display)
    capture.wantsHEVC = bench && CommandLine.arguments.contains("--hevc")
    try await capture.configure(5)
    if bench {
      try await Task.sleep(for: .seconds(8))
      try await capture.stream.stopCapture()
      return
    }
    var activity: Task<Void, Never>?
    if #available(macOS 14.2, *) { activity = Dictation.watch() }
    defer { activity?.cancel() }
    watchFields()
    let board = NSPasteboard.general
    var revision = board.changeCount
    let watcher = Task { @MainActor in
      while !Task.isCancelled {
        do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
        let next = board.changeCount
        guard next != revision else { continue }
        revision = next
        // Metadata only. Clipboard text stays on the Mac until a user gesture.
        reportEvent(["clipboard": next, "available": offersPlainText(board)])
      }
    }
    defer { watcher.cancel() }
    #if CAPTURE_LATENCY_TRACE
    let input = Input(probeStart: { capture.beginLatencyProbe($0, receivedAt: $1, postStartedAt: $2) },
      probePosted: { capture.latencyProbePosted($0, at: $1) }, beforeInput: { capture.noteInput(at: $0, keyboard: $1 == .keyboard, scrolling: $1 == .scroll) })
    #else
    let input = Input(beforeInput: { capture.noteInput(at: $0, keyboard: $1 == .keyboard, scrolling: $1 == .scroll) })
    #endif
    releaseStuckModifiers()
    defer { input.release() }
    reportEvent(["boardPasteSupported": true])
    try await CommandReader().consume { line in
      if line == "suspend" {
        setFieldScanningPaused(true)
        input.release()
        capture.queue.async {
          capture.cadence.suspend()
          capture.scheduleRepeat()
        }
        return
      }
      if line == "resume" {
        setFieldScanningPaused(false)
        capture.queue.async {
          capture.cadence.resume(at: now())
          capture.refresh()
        }
        return
      }
      if line == "release" {
        input.release()
        return
      }
      if line == "idr" {
        capture.queue.async { capture.refresh() }
        return
      }
      if line == "hevc" || line == "hevc:93" || line == "avc" {
        let hevc = line != "avc"
        let low = line == "hevc:93"
        if capture.wantsHEVC != hevc || capture.hevcLevel93 != low {
          capture.wantsHEVC = hevc
          capture.hevcLevel93 = low
          try await capture.configure(capture.quality)
        }
        if hevc && !capture.wantsHEVC {
          reportEvent(["codecUnavailable": "h265"])
        }
        return
      }
      if line.hasPrefix("idle-fps:"), let value = Int(line.dropFirst(9)) {
        // Ritmi yakalama kuyruğunda değiştir; kodlayıcı ve RTC oturumu aynı kalır.
        capture.queue.async {
          if capture.cadence.setIdleFPS(value) {
            capture.scheduleRepeat()
            reportEvent(["idleFps": value])
          }
        }
        return
      }
      if line.hasPrefix("focus:") {
        let fields = line.dropFirst(6).split(separator: ",")
        let values = fields.compactMap { Int($0) }
        capture.setFocus(fields.count == 4 ? FocusRegion(values) : nil)
        return
      }
      if line.hasPrefix("budget:"), let value = Int(line.dropFirst(7)) {
        capture.adjustBudget(value)
        return
      }
      if let level = Int(line), (0...5).contains(level) {
        if level != capture.quality { try await capture.configure(level) }
        return
      }
      switch await input.receive(line) {
      case .accepted:
        capture.queue.async {
          capture.cadence.interacted(at: now())
          capture.scheduleRepeat()
        }
      case .rejected:
        reportEvent(["inputRejected": true])
      case .textChanged:
        break // Input already sent the correlated failure.
      case .permissionLost:
        reportEvent(["permissionLost": true])
        input.release()
        exit(2)
      }
    }
  }
}
#endif
