import CoreVideo
import CoreMedia
import Foundation
import VideoToolbox

// No display capture or desktop permissions. Drive the production cadence
// with synthetic times, then encode those scheduled frames from NV12 buffers.
@main struct FrameCadenceTest {
  static func main() throws {
    var cadence = FrameCadence()
    var scheduled: [(Double, Bool)] = []
    func emit(_ t: Double, changed: Bool = false, force: Bool = false) {
      if changed { cadence.changed(at: t) }
      if !cadence.suspended && (changed || cadence.shouldRepeat(at: t, force: force)) {
        cadence.submitted(at: t)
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
    func makeBuffer(_ y: UInt8) -> CVPixelBuffer {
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
  }
}
