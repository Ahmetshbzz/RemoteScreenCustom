import CoreVideo
import CoreMedia
import Foundation
import VideoToolbox

// No display capture or desktop permissions. Drive the production cadence
// with synthetic times, then encode those scheduled frames from NV12 buffers.
@main struct FrameCadenceTest {
  static func main() throws {
    // Real dispatch source, no desktop capture. Reproduce a static 2 FPS
    // receiver and verify there is no 60 Hz polling between duplicates.
    final class PacerProbe: @unchecked Sendable {
      let queue = DispatchQueue(label: "pacer.test")
      let sent = DispatchSemaphore(value: 0)
      var cadence = FrameCadence()
      var ticks = 0
      lazy var pacer = FramePacer(queue: queue) { [weak self] in self?.tick() }
      func arm() {
        let time = now()
        pacer.schedule(cadence.nextRepeat(at: time, force: false), at: time)
      }
      func tick() {
        ticks += 1
        let time = now()
        if cadence.shouldRepeat(at: time, force: false) {
          cadence.submitted(at: time, generation: nil)
          sent.signal()
        }
        arm()
      }
    }
    let probe = PacerProbe()
    probe.queue.sync {
      probe.cadence.setIdleFPS(2)
      probe.cadence.submitted(at: now(), generation: nil)
      probe.arm()
    }
    for _ in 0..<4 { precondition(probe.sent.wait(timeout: .now() + 1) == .success) }
    let ticks = probe.queue.sync { probe.ticks }
    precondition((4...6).contains(ticks))
    probe.queue.sync {
      probe.cadence.willPostInput(at: now(), keyboard: true)
      probe.arm()
    }
    precondition(probe.sent.wait(timeout: .now() + 0.2) == .success)
    let stoppedAt = probe.queue.sync {
      probe.cadence.suspend()
      probe.arm()
      return probe.ticks
    }
    precondition(probe.sent.wait(timeout: .now() + 0.55) == .timedOut)
    precondition(probe.queue.sync { probe.ticks } == stoppedAt)
    print("PASS idle 2 FPS: \(ticks) timer callbacks for four frames, typing preempts idle, suspended timer silent")
    var retry = FrameCadence()
    retry.submitted(at: 0, generation: nil)
    precondition(retry.shouldSubmitSample(at: 0.001, meaningful: true, force: false))
    precondition(retry.nextRepeat(at: 0.001, force: false, minimumInterval: 1.0/30) == 1.0/30)
    precondition(retry.nextRepeat(at: 0.001, force: true) == 0.001)
    // Ayar değişikliklerinin gerçek zaman kapısına etkisini ve giriş önceliğini doğrula.
    for fps in [2,4,6,8,10] {
      var adjustable = FrameCadence()
      precondition(adjustable.setIdleFPS(fps))
      precondition(!adjustable.setIdleFPS(60) && adjustable.idleFPS == fps)
      adjustable.submitted(at: 0, generation: nil)
      precondition(!adjustable.shouldRepeat(at: 0.99 / Double(fps), force: false))
      precondition(adjustable.shouldRepeat(at: 1.01 / Double(fps), force: false))
      precondition(adjustable.shouldSubmitSample(at: 0.001, meaningful: true, force: false))
      adjustable.suspend()
      precondition(!adjustable.shouldRepeat(at: 100, force: true))
      adjustable.resume(at: 100)
      precondition(adjustable.shouldRepeat(at: 100, force: true))
    }
    var reader = FrameCadence()
    precondition(reader.setIdleFPS(2))
    var quiet = 0
    for tick in 0..<720 {
      let t = Double(tick) / 60
      if reader.shouldSubmitSample(at: t, meaningful: false, force: false) {
        reader.submitted(at: t, generation: reader.latestGeneration)
        quiet += 1
      }
    }
    precondition((23...24).contains(quiet))
    for tick in 0..<120 {
      let t = 12 + Double(tick) / 60
      precondition(reader.shouldSubmitSample(at: t, meaningful: true, force: false))
      reader.submitted(at: t, generation: reader.latestGeneration)
    }
    reader.willPostInput(at: 14, keyboard: true)
    precondition(reader.shouldSubmitSample(at: 14.001, meaningful: false, force: false))
    precondition(reader.shouldRepeat(at: 14.002, force: true))
    print("PASS reading: \(quiet) frames/12s, motion 120/2s, immediate typing and IDR")
    // Teşhis yalnız monoton süreleri kullanır; olaydan önceki eski kareyi ve
    // iki saniyeden geç gelen sonucu kabul etmez. RTP PTS u32 taşar.
    var trace = CaptureLatencyTrace(id: 7, receivedAt: 10, postStartedAt: 10.001)
    precondition(trace.event("posted", at: 10.003) != nil)
    precondition(trace.changed(stamp: 10.000, observedAt: 10.010, generation: 1) == nil)
    let capture = trace.changed(stamp: 10.014, observedAt: 10.016, generation: 2,
      callbackAt: 10.0145, workStartedAt: 10.015)
    precondition(capture?.stage == "capture" && abs((capture?.sourceMs ?? 0) - 14) < 0.001)
    precondition(abs((capture?.callbackMs ?? 0) - 14.5) < 0.001 && abs((capture?.workStartMs ?? 0) - 15) < 0.001 && abs((capture?.motionMs ?? 0) - 1) < 0.001)
    precondition(trace.changed(stamp: 10.020, observedAt: 10.021, generation: 3) == nil)
    precondition(!trace.canTrace(generation: 1, now: 10.020))
    precondition(trace.canTrace(generation: 2, now: 10.020) && trace.canTrace(generation: 3, now: 10.020))
    precondition(trace.encoded(at: 10.030, writtenAt: 10.031, pts: UInt32.max)?.pts == UInt32.max)
    precondition(trace.encoded(at: 12.1, writtenAt: 12.2, pts: 0) == nil)
    precondition(trace.timeout.elapsedMs == 2000)
    print("PASS native latency trace: stale frame ignored, generation correlation, bounded host durations and packet PTS")
    // En fazla tek bekleyen örnek; eski kareler işçinin arkasında sıra oluşturmaz.
    let mailbox = LatestFrameMailbox<Int>()
    precondition(mailbox.publish(1) && mailbox.take() == 1)
    for i in 2...1000 { precondition(!mailbox.publish(i)) }
    precondition(mailbox.hasPending && mailbox.finish())
    precondition(mailbox.take() == 1000 && !mailbox.finish())
    precondition(mailbox.publish(1001) && mailbox.take() == 1001 && !mailbox.finish())
    precondition(FrameDamage.classify(nil, width: 1920, height: 1200) == .unknown)
    precondition(FrameDamage.classify([CGRect](), width: 1920, height: 1200) == .none)
    precondition(FrameDamage.classify([CGRect(x: 0, y: 0, width: 10, height: 10)], width: 1920, height: 1200) == .minor)
    precondition(FrameDamage.classify([CGRect(x: 0, y: 0, width: 200, height: 100)], width: 1920, height: 1200) == .substantial)
    var typing = FrameCadence()
    typing.submitted(at: 0, generation: nil)
    typing.willPostInput(at: 1)
    precondition(!typing.shouldRepeat(at: 1.016, force: false))
    precondition(typing.shouldRepeat(at: 1.016, force: true))
    precondition(typing.shouldRepeat(at: 1.034, force: false))
    typing.willPostInput(at: 2)
    precondition(typing.shouldSubmitSample(at: 2.002, meaningful: false, force: false))
    precondition(typing.shouldRepeat(at: 2.016, force: false))
    print("PASS typing: defer duplicates only, admit small changes and retry immediately")
    var burst = FrameCadence()
    burst.willPostInput(at: 0, keyboard: true)
    burst.submitted(at: 0.010, generation: nil)
    var repeats = 0
    for i in 1...24 {
      let t = 0.010 + Double(i) / 60
      if burst.shouldRepeat(at: t, force: false) {
        repeats += 1
        burst.submitted(at: t, generation: nil)
      }
    }
    precondition(repeats == 5 && !burst.isActive(at: 0.41))
    precondition(!burst.shouldRepeat(at: 0.55, force: false))
    precondition(burst.shouldRepeat(at: 0.65, force: false))
    burst.willPostInput(at: 1, keyboard: true)
    burst.submitted(at: 1.03, generation: nil)
    precondition(burst.shouldSubmitSample(at: 1.031, meaningful: false, force: false))
    burst.suspend()
    precondition(!burst.shouldRepeat(at: 1.10, force: true))
    burst.resume(at: 1.12)
    burst.submitted(at: 1.13, generation: nil)
    precondition(!burst.shouldRepeat(at: 1.19, force: false))
    print("PASS short typing burst, minor damage, idle return and cancellation")
    var scrollInput = FrameCadence()
    scrollInput.submitted(at: 0, generation: nil)
    scrollInput.willPostInput(at: 0.01, scrolling: true)
    precondition(!scrollInput.shouldRepeat(at: 0.05, force: false))
    precondition(scrollInput.shouldSubmitSample(at: 0.051, meaningful: false, force: false))
    print("PASS typing repeats \(repeats) in 400ms, scroll sends minor updates without preemptive duplicates")
    var freshInput = FrameCadence(); freshInput.interacted(at: 1.0); freshInput.interacted(at: 0.9)
    precondition(freshInput.hasRecentInput(at: 1.001) && !freshInput.hasRecentInput(at: 1.251))
    print("PASS latest-frame mailbox coalesces 1000 callbacks; input fast path bounded; dirty metadata classified")
    // İlk dokunuşun ardından eski heartbeat, yeni kareyi dolu kodlayıcıya
    // denk getirebilir. Başka compositor çağrısı olmadan bekleyen kareyi dene.
    var backlog = FrameCadence()
    let slots = EncoderSlots()
    func attempt(_ t: Double, generation: UInt64?, interval: Double = 0,
      accepted: Bool = true) -> Bool {
      guard backlog.canEncode(at: t, minimumInterval: interval),
        slots.acquire() else { return false }
      defer { slots.release() }
      guard accepted else { return false }
      backlog.submitted(at: t, generation: generation)
      return true
    }
    precondition(backlog.shouldSubmitSample(at: 0, meaningful: true, force: false))
    let old = backlog.latestGeneration
    precondition(attempt(0, generation: old))
    backlog.interacted(at: 1.0)
    precondition(backlog.shouldRepeat(at: 1.0, force: false))
    precondition(attempt(1.0, generation: nil), "Duplicate heartbeat before actual change")
    precondition(backlog.shouldSubmitSample(at: 1.001, meaningful: true, force: false))
    let first = backlog.latestGeneration
    precondition(slots.acquire())
    precondition(slots.acquire())
    precondition(!attempt(1.001, generation: first))
    precondition(backlog.pendingGeneration == first)
    precondition(backlog.shouldRepeat(at: 1.0167, force: false), "Busy slot must not hide first input frame for 250ms")
    // Yeni özdeş örnek dahi bekleyen görüntünün yerine geçer; sahte eski
    // gönderim veya VideoToolbox reddi pending neslini silemez.
    precondition(backlog.shouldSubmitSample(at: 1.017, meaningful: false, force: false))
    let newest = backlog.latestGeneration
    precondition(newest != first && backlog.pendingGeneration == newest)
    precondition(!slots.acquire())
    precondition(slots.release(), "First free slot must wake the capture queue")
    precondition(!slots.release(), "Only one retry per blockage")
    precondition(attempt(1.018, generation: first))
    precondition(backlog.pendingGeneration == newest)
    precondition(!attempt(1.034, generation: newest, accepted: false))
    precondition(backlog.pendingGeneration == newest)
    precondition(backlog.shouldRepeat(at: 1.035, force: false))
    precondition(attempt(1.035, generation: newest))
    precondition(backlog.pendingGeneration == nil)
    precondition(!backlog.shouldRepeat(at: 1.052, force: false), "Do not repeat at 60 Hz after retry succeeds")
    print("PASS pending latest: first input frame survives two busy slots, supersession, stale submission, and encode rejection")

    // Main tier 3.1 HEVC: eski tekrar + ilk yeni örnek 30 FPS aralığına
    // denk gelirse pending sonraki uygun 60 Hz denemesinde kabul edilmelidir.
    backlog = FrameCadence()
    let hevcInterval = 1.0 / 30
    precondition(backlog.shouldSubmitSample(at: 0, meaningful: true, force: false))
    precondition(attempt(0, generation: backlog.latestGeneration, interval: hevcInterval))
    backlog.interacted(at: 2.0)
    precondition(attempt(2.0, generation: nil, interval: hevcInterval))
    precondition(backlog.shouldSubmitSample(at: 2.003, meaningful: false, force: false))
    let hevcFirst = backlog.latestGeneration
    precondition(!attempt(2.003, generation: hevcFirst, interval: hevcInterval))
    precondition(backlog.shouldRepeat(at: 2.0167, force: false))
    precondition(!attempt(2.0167, generation: hevcFirst, interval: hevcInterval))
    precondition(backlog.pendingGeneration == hevcFirst)
    precondition(backlog.shouldRepeat(at: 2.034, force: false))
    precondition(attempt(2.034, generation: hevcFirst, interval: hevcInterval))
    precondition(backlog.pendingGeneration == nil)
    precondition(!backlog.shouldRepeat(at: 2.05, force: false))
    precondition(backlog.shouldSubmitSample(at: 2.06, meaningful: true, force: false))
    backlog.suspend()
    precondition(backlog.pendingGeneration == nil && !backlog.shouldRepeat(at: 3, force: true))
    precondition(!backlog.shouldSubmitSample(at: 3.1, meaningful: false, force: true))
    backlog.resume(at: 3.2)
    precondition(backlog.shouldRepeat(at: 3.2, force: true))
    backlog.resetEncoder()
    precondition(backlog.canEncode(at: 3.2, minimumInterval: hevcInterval))
    print("PASS HEVC 30 FPS guard: latest small input update retried at 34 ms without bypassing limit; suspend clears pending")
    // Her saniye bir değişim, aralarda aynı görüntüyü bildiren 60 Hz compositor.
    var periodic = FrameCadence()
    var packets = 0
    for i in 0..<600 {
      let time = Double(i) / 60
      let changed = i % 60 == 0
      let submit = periodic.shouldSubmitSample(at: time, meaningful: changed, force: false)
      precondition(!changed || submit)
      if submit || periodic.shouldRepeat(at: time, force: false) {
        periodic.submitted(at: time, generation: periodic.pendingGeneration)
        packets += 1
      }
    }
    precondition(packets == 40, "Unexpected repeated frames after isolated changes")
    periodic.interacted(at: 10)
    precondition(periodic.shouldRepeat(at: 10, force: false))
    periodic.submitted(at: 10, generation: nil)
    precondition(!periodic.shouldRepeat(at: 10.02, force: false))
    precondition(periodic.shouldSubmitSample(at: 10.021, meaningful: false, force: false))
    print("PASS periodic changes: \(packets) frames/10s")

    for fps in [2, 4, 6, 8, 10] {
      var scroll = FrameCadence()
      scroll.setIdleFPS(fps)
      for i in 0...6 {
        let t = Double(i) * 0.020
        precondition(scroll.shouldSubmitSample(at: t, meaningful: true, force: false))
        scroll.submitted(at: t, generation: scroll.latestGeneration)
        precondition(!scroll.shouldRepeat(at: t + 0.049, force: false))
        precondition(scroll.shouldRepeat(at: t + 0.051, force: false) == (i >= 2))
      }
      let t = 0.120 + 0.050
      precondition(scroll.nextRepeat(at: 0.12, force: false) == t)
      var zoomed = scroll
      zoomed.focused = true
      precondition(zoomed.nextRepeat(at: 0.12, force: false) == 0.120 + 0.075)
      var hidden = scroll
      hidden.suspend()
      precondition(hidden.nextRepeat(at: t, force: false) == nil)
      hidden.resume(at: t)
      hidden.submitted(at: t, generation: nil)
      precondition(!hidden.shouldRepeat(at: t + 0.08, force: false))
      scroll.submitted(at: t, generation: nil)
      precondition(scroll.nextRepeat(at: t, force: false) == t + 1.0 / Double(fps))
    }
    print("PASS one early inter frame after motion, then normal idle cadence at every rate")

    var cadence = FrameCadence()
    var scheduled: [(Double, Bool)] = []
    func emit(_ t: Double, changed: Bool = false, force: Bool = false) {
      let wanted = changed && cadence.shouldSubmitSample(at: t, meaningful: true, force: force)
      if !cadence.suspended && (wanted || cadence.shouldRepeat(at: t, force: force)) {
        cadence.submitted(at: t, generation: cadence.pendingGeneration)
        scheduled.append((t, force))
      }
    }
    emit(0, changed: true, force: true)
    for i in 1...300 { emit(Double(i) / 60) }
    let idle = scheduled.filter { $0.0 >= 1 && $0.0 < 5 }.count
    precondition((14...17).contains(idle), "Expected about 4 FPS at idle; got \(idle) / 4s")
    // The very first new frame is presented, even immediately after a repeat.
    let firstChange = 5.0001
    let before = scheduled.count
    emit(firstChange, changed: true)
    precondition(scheduled.count == before + 1)
    for i in 1...120 { emit(firstChange + Double(i) / 60, changed: true) }
    let moving = scheduled.count - before
    precondition(moving == 121)

    cadence.interacted(at: 7.01)
    let beforeInput = scheduled.count
    emit(7.04)
    precondition(scheduled.count == beforeInput + 1)
    for i in 1...60 { emit(7.04 + Double(i) / 60) }
    let beforeRecovery = scheduled.count
    emit(8.041, force: true)
    precondition(scheduled.count == beforeRecovery + 1, "IDR must bypass idle interval")

    cadence.suspend()
    let beforeHidden = scheduled.count
    for i in 1...180 { emit(8.041 + Double(i) / 60, changed: true, force: true) }
    precondition(scheduled.count == beforeHidden, "Hidden capture must not encode")
    cadence.resume(at: 11.05)
    emit(11.05, force: true)
    precondition(scheduled.count == beforeHidden + 1, "Wake needs immediate IDR")

    print("PASS cadence: stable idle \(idle) frames/4s; motion \(moving - 1) frames/2s; hidden 0 frames/3s")
    // Use real VideoToolbox software AVC encoding of artificial solid colors
    // and the production packet formatter, not screen capture or mock decoding.
    let width = 128, height = 80
    let encoder = try Capture.encoder(width, height, 60, 2_000_000, false)
    defer { VTCompressionSessionInvalidate(encoder) }
    func makeBuffer(_ y: UInt8, _ width: Int = 128, _ height: Int = 80) -> CVPixelBuffer {
      var pixel: CVPixelBuffer?
      precondition(CVPixelBufferCreate(kCFAllocatorDefault, width, height,
        kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, nil, &pixel) == kCVReturnSuccess)
      guard let pixel else { fatalError("Missing NV12 fixture") }
      CVPixelBufferLockBaseAddress(pixel, [])
      for plane in 0..<2 {
        let n = CVPixelBufferGetBytesPerRowOfPlane(pixel, plane)
          * CVPixelBufferGetHeightOfPlane(pixel, plane)
        memset(CVPixelBufferGetBaseAddressOfPlane(pixel, plane), Int32(plane == 0 ? y : 128), n)
      }
      CVPixelBufferUnlockBaseAddress(pixel, [])
      return pixel
    }
    // The focus filter must never alter source surfaces or the visible
    // text. Pad the visible bounds, preserve UV and bound the pool.
    do {
      let filter = FocusFilter()
      precondition(FocusRegion([-1,0,500,500]) == nil)
      precondition(FocusRegion([0,0,1000,1000]) == nil)
      precondition(FocusRegion([0,0,0,500]) == nil)
      let region = FocusRegion([250,250,750,750])!
      let src = makeBuffer(16)
      func pixel(_ image: CVPixelBuffer, _ x: Int, _ y: Int, plane: Int = 0, write: UInt8? = nil) -> UInt8 {
        CVPixelBufferLockBaseAddress(image, [])
        defer { CVPixelBufferUnlockBaseAddress(image, []) }
        let ptr = CVPixelBufferGetBaseAddressOfPlane(image,plane)!.assumingMemoryBound(to: UInt8.self)
        let offset = y * CVPixelBufferGetBytesPerRowOfPlane(image,plane) + x
        if let write { ptr[offset] = write }
        return ptr[offset]
      }
      for x in [12, 28, 64, 99, 118] { _ = pixel(src, x, 40, write: 230) }
      _ = pixel(src, 12, 2, plane: 1, write: 119)
      let first = filter.render(src, region: region)!
      let second = filter.render(src, region: region)!
      withExtendedLifetime((first,second)) {
        precondition(filter.render(src, region: region) == nil)
        for x in [28,64,99] { precondition(pixel(first,x,40) == 230) }
        precondition(pixel(first,12,40) < 100 && pixel(first,118,40) < 100)
        precondition(pixel(src,12,40) == 230 && pixel(first,12,2,plane:1) == 119)
      }
      print("PASS focus preserves viewport, margin, color and source; two surfaces maximum")
    }
    // Inject complete callbacks at 60 Hz even on unchanged pixels, as
    // observed on the Mac compositor. Exercise the exact production gate.
    let still = makeBuffer(48), other = makeBuffer(184), tiny = makeBuffer(48)
    CVPixelBufferLockBaseAddress(tiny, [])
    let tinyY = CVPixelBufferGetBaseAddressOfPlane(tiny, 0)!.assumingMemoryBound(to: UInt8.self)
    let tinyPitch = CVPixelBufferGetBytesPerRowOfPlane(tiny, 0)
    tinyY[4 * tinyPitch + 4] = 184
    CVPixelBufferUnlockBaseAddress(tiny, [])
    let color = makeBuffer(48)
    CVPixelBufferLockBaseAddress(color, [])
    memset(CVPixelBufferGetBaseAddressOfPlane(color, 1), 200,
      CVPixelBufferGetBytesPerRowOfPlane(color, 1) * CVPixelBufferGetHeightOfPlane(color, 1))
    CVPixelBufferUnlockBaseAddress(color, [])
    let gate = FrameMotion()
    var compositor = FrameCadence()
    var emitted = [(Double, CVPixelBuffer)]()
    func callback(_ image: CVPixelBuffer, at t: Double, force: Bool = false) {
      guard !compositor.suspended else { return }
      let changed = gate.changed(image)
      if compositor.shouldSubmitSample(at: t, meaningful: changed, force: force) {
        compositor.submitted(at: t, generation: compositor.pendingGeneration)
        emitted.append((t, image))
      }
    }
    for i in 0..<300 { callback(still, at: Double(i) / 60) }
    let completeIdle = emitted.filter { $0.0 >= 1 && $0.0 < 5 }.count
    precondition((14...17).contains(completeIdle))
    let completeBefore = emitted.count
    for i in 0..<120 { callback(i % 2 == 0 ? other : still, at: 5 + Double(i) / 60) }
    precondition(emitted.count - completeBefore == 120)
    let beforeTiny = emitted.count
    for i in 0..<180 { callback(i % 2 == 0 ? tiny : still, at: 7 + Double(i) / 60) }
    let tinyIdle = emitted.filter { $0.0 >= 8 && $0.0 < 10 }.count
    precondition((7...9).contains(tinyIdle))
    precondition(emitted.dropFirst(beforeTiny).contains { $0.1 === tiny },
      "Small changes must still reach a full-frame heartbeat")
    compositor.interacted(at: 10)
    let beforeInputTiny = emitted.count
    callback(tiny, at: 10.001)
    precondition(emitted.count == beforeInputTiny + 1,
      "Input must bypass the quiet-image gate immediately")
    compositor.suspend()
    let beforeHiddenComplete = emitted.count
    callback(other, at: 10.02, force: true)
    precondition(emitted.count == beforeHiddenComplete)
    compositor.resume(at: 10.03)
    callback(other, at: 10.03, force: true)
    precondition(emitted.count == beforeHiddenComplete + 1)
    gate.reset()
    precondition(gate.changed(still))
    precondition(!gate.changed(still))
    precondition(gate.changed(color), "Isoluminant color changes must count")
    // Padded rows, both chroma bytes and the clamped bottom-right cell.
    // The 130x82 test grid needs six changed samples. Accept the sixth
    // even after the first five arrived via separate small updates.
    let cumulative = makeBuffer(48, 130, 82)
    precondition(gate.changed(cumulative))
    for n in 0..<6 {
      CVPixelBufferLockBaseAddress(cumulative, [])
      let plane = CVPixelBufferGetBaseAddressOfPlane(cumulative, 1)!.assumingMemoryBound(to: UInt8.self)
      let line = CVPixelBufferGetBytesPerRowOfPlane(cumulative, 1)
      let uv = n == 0 ? 128 : 132 - 8*n
      plane[40 * line + uv + 1] = 140
      CVPixelBufferUnlockBaseAddress(cumulative, [])
      precondition(gate.changed(cumulative) == (n == 5))
    }
    precondition(!gate.changed(cumulative))
    precondition(gate.changed(makeBuffer(48)))
    precondition(!gate.changed(makeBuffer(59)), "Ignore an eleven-step change")
    precondition(gate.changed(makeBuffer(60)), "Compare against the accepted reference")
    let hd = makeBuffer(48, 2048, 1280)
    precondition(gate.changed(hd), "Size changes must reset comparison")
    // A short terminal update between idle ticks used to wait 499 ms.
    // A single changed sample stays below both thresholds.
    do {
      let patch = makeBuffer(48, 2048, 1280)
      func mark(_ count: Int) {
        CVPixelBufferLockBaseAddress(patch, [])
        let pixels = CVPixelBufferGetBaseAddressOfPlane(patch, 0)!.assumingMemoryBound(to: UInt8.self)
        let pitch = CVPixelBufferGetBytesPerRowOfPlane(patch, 0)
        for n in 0..<count { pixels[4 * pitch + 4 + 8 * n] = 184 }
        CVPixelBufferUnlockBaseAddress(patch, [])
      }
      mark(1)
      precondition(!gate.changed(patch) && !gate.localizedChange)
      mark(12)
      precondition(!gate.changed(patch) && gate.localizedChange)
      precondition(!gate.changed(patch) && !gate.localizedChange)
      precondition(!gate.changed(hd) && gate.localizedChange)
      for fps in [2, 4, 6, 8, 10] {
        var c = FrameCadence()
        c.setIdleFPS(fps)
        c.submitted(at: 0, generation: nil)
        precondition(c.shouldSubmitSample(at: 0.001, meaningful: false, force: false, localized: true))
        c.submitted(at: 0.001, generation: c.latestGeneration)
        precondition(!c.shouldSubmitSample(at: 0.010, meaningful: false, force: false, localized: true))
        precondition(!c.shouldSubmitSample(at: 0.055, meaningful: false, force: false))
        precondition(c.localizedPending && !c.shouldRepeat(at: 0.067, force: false))
        let due = c.nextRepeat(at: 0.055, force: false)!
        precondition(abs(due - (0.001 + 1.0/15)) < 1e-9 && c.shouldRepeat(at: due, force: false))
        var hidden = c
        hidden.suspend()
        precondition(!hidden.localizedPending && hidden.nextRepeat(at: 1, force: true) == nil)
        c.submitted(at: due, generation: nil)
        precondition(!c.localizedPending)
        precondition(c.nextRepeat(at: due, force: false) == due + 1.0 / Double(fps))
        var sent = 0
        for n in 0..<120 {
          let t = 1.0 + Double(n)/60
          if c.shouldSubmitSample(at: t, meaningful: false, force: false, localized: true) {
            sent += 1
            c.submitted(at: t, generation: c.latestGeneration)
          }
        }
        precondition((24...30).contains(sent))
        precondition(c.shouldSubmitSample(at: 3, meaningful: true, force: false))
        c.submitted(at: 3, generation: c.latestGeneration)
        c.willPostInput(at: 3.001, keyboard: true)
        precondition(c.shouldSubmitSample(at: 3.002, meaningful: false, force: false))
      }
      let encoder = try Capture.encoder(2048, 1280, 60, 8_100_000, false)
      defer { VTCompressionSessionInvalidate(encoder) }
      let packets = Results()
      var c = FrameCadence()
      c.setIdleFPS(2)
      c.submitted(at: 0, generation: nil)
      func encode(_ pixel: CVPixelBuffer, at time: Double) throws {
        try check(VTCompressionSessionEncodeFrame(encoder, imageBuffer: pixel,
          presentationTimeStamp: CMTime(seconds: time, preferredTimescale: 1_000_000),
          duration: .invalid, frameProperties: nil, infoFlagsOut: nil
        ) { status, _, sample in
          guard status == noErr, let sample, let bytes = packet(sample, now(), false, 0, 0),
                bytes.count > 25 else { return }
          packets.lock.withLock { packets.count += 1 }
        })
        c.submitted(at: time, generation: c.pendingGeneration)
      }
      precondition(c.shouldSubmitSample(at: 0.001, meaningful: false, force: false, localized: true))
      try encode(patch, at: 0.001)
      precondition(!c.shouldSubmitSample(at: 0.010, meaningful: false, force: false, localized: true))
      let deadline = c.nextRepeat(at: 0.010, force: false)!
      precondition(c.shouldRepeat(at: deadline, force: false))
      try encode(hd, at: deadline)
      try check(VTCompressionSessionCompleteFrames(encoder, untilPresentationTimeStamp: .invalid))
      precondition(packets.count == 2)
      print("PASS Retina patch: immediate first update, 67 ms final deadline, unchanged idle and input bypass")
    }
    let compareStart = DispatchTime.now().uptimeNanoseconds
    for _ in 0..<120 { precondition(!gate.changed(hd)) }
    let perFrame = Double(DispatchTime.now().uptimeNanoseconds - compareStart) / 120 / 1e6
    print("Synthetic 2048×1280 comparison average: \(String(format: "%.3f", perFrame)) ms")
    print("PASS 60 Hz complete callbacks: unchanged image \(completeIdle)/4s; real movement 120/2s; tiny changes \(tinyIdle)/2s; input and resume immediate")

    let buffers = [makeBuffer(48), makeBuffer(184)]
    final class Results: @unchecked Sendable {
      let lock = NSLock()
      var count = 0
      var idle = 0
      var moving = 0
      var keys = 0
    }
    let results = Results()
    for (index, item) in scheduled.enumerated() {
      let (t, force) = item
      let pixel = buffers[t >= firstChange && t < firstChange + 2 ? index % 2 : 0]
      let flags = force ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
      let pts = CMTime(seconds: t, preferredTimescale: 1_000_000)
      try check(VTCompressionSessionEncodeFrame(encoder, imageBuffer: pixel,
        presentationTimeStamp: pts, duration: .invalid, frameProperties: flags, infoFlagsOut: nil
      ) { code, _, sample in
        guard code == 0, let sample,
          let encoded = packet(sample, now(), false, 0, 0), encoded.count > 25
        else { return }
        results.lock.lock()
        results.count += 1
        if t >= 1 && t < 5 { results.idle += 1 }
        if t > firstChange && t <= firstChange + 2 { results.moving += 1 }
        if force && encoded[15] & 4 != 0 { results.keys += 1 }
        results.lock.unlock()
      })
    }
    try check(VTCompressionSessionCompleteFrames(encoder, untilPresentationTimeStamp: .invalid))
    precondition(results.count == scheduled.count)
    precondition(results.idle == idle && results.moving == 120)
    precondition(results.keys == 3)
    print("PASS VideoToolbox synthetic AVC: \(results.count) real packets; idle \(results.idle) /4s; motion \(results.moving) /2s; all 3 requested IDRs encoded")

    let gatedEncoder = try Capture.encoder(width, height, 60, 2_000_000, false)
    defer { VTCompressionSessionInvalidate(gatedEncoder) }
    let gated = Results()
    for (t, image) in emitted {
      let isIdle = (t >= 1 && t < 5) || (t >= 8 && t < 10)
      try check(VTCompressionSessionEncodeFrame(gatedEncoder, imageBuffer: image,
        presentationTimeStamp: CMTime(seconds: t, preferredTimescale: 1_000_000),
        duration: .invalid, frameProperties: nil, infoFlagsOut: nil
      ) { code, _, sample in
        guard code == 0, let sample,
          let encoded = packet(sample, now(), false, 0, 0, idle: isIdle),
          encoded.count > 25
        else { return }
        gated.lock.lock()
        gated.count += 1
        if t >= 1 && t < 5 && encoded[15] & 8 != 0 { gated.idle += 1 }
        if t >= 5 && t < 7 && encoded[15] & 8 == 0 { gated.moving += 1 }
        gated.lock.unlock()
      })
    }
    try check(VTCompressionSessionCompleteFrames(gatedEncoder, untilPresentationTimeStamp: .invalid))
    precondition(gated.count == emitted.count)
    precondition(gated.idle == completeIdle && gated.moving == 120)
    print("PASS complete callback → VideoToolbox packets: \(gated.count) total, idle \(gated.idle)/4s and moving \(gated.moving)/2s; cadence flags verified")
  }
}
