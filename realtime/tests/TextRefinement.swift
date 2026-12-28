import AppKit
import CoreText
import VideoToolbox

// Optional hardware benchmark. Use only generated text and keep all frames
// in memory. Report luma fidelity, not end-to-end latency or readability.
@main struct TextRefinement {
  static let width = 2048, height = 1280, end = 52, step = 37
  static let format = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange

  static func page() -> CGContext {
    let gray = CGContext(data: nil, width: width, height: 4096, bitsPerComponent: 8,
      bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
    gray.setFillColor(gray: 235.0 / 255, alpha: 1)
    gray.fill(CGRect(x: 0, y: 0, width: width, height: gray.height))
    for row in 0..<125 {
      let str = String(repeating: "\(row*913)  İstanbul → Görüntü akışı    let index = values[\(row)];   ", count: 4)
      let attr = NSAttributedString(string: str, attributes: [
        .font: NSFont.monospacedSystemFont(ofSize: CGFloat(17 + row % 9), weight: .regular),
        .foregroundColor: NSColor(white: 0.1, alpha: 1)])
      gray.textPosition = CGPoint(x: 12, y: row * 33 + 6)
      CTLineDraw(CTLineCreateWithAttributedString(attr), gray)
    }
    return gray
  }

  static func frame(_ page: CGContext, _ index: Int) throws -> CVPixelBuffer {
    var pixel: CVPixelBuffer?
    try check(CVPixelBufferCreate(nil, width, height, format,
      [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pixel))
    let image = pixel!
    try check(CVPixelBufferLockBaseAddress(image, []))
    defer { CVPixelBufferUnlockBaseAddress(image, []) }
    let dst = CVPixelBufferGetBaseAddressOfPlane(image, 0)!
    let stride = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
    for y in 0..<height {
      memcpy(dst + y * stride, page.data! + (index * step + y) * width, width)
    }
    memset(CVPixelBufferGetBaseAddressOfPlane(image, 1)!, 128,
      CVPixelBufferGetBytesPerRowOfPlane(image, 1) * height / 2)
    return image
  }

  static func psnr(_ image: CVPixelBuffer, _ page: CGContext, center: Bool) -> Double {
    precondition(CVPixelBufferGetPixelFormatType(image) == format)
    precondition(CVPixelBufferLockBaseAddress(image, .readOnly) == 0)
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    let dst = CVPixelBufferGetBaseAddressOfPlane(image, 0)!.assumingMemoryBound(to: UInt8.self)
    let stride = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
    let src = page.data!.assumingMemoryBound(to: UInt8.self) + end * step * width
    let dx = center ? width/4 : 0, dy = center ? height/4 : 0
    var error = 0
    for y in dy..<(height-dy) {
      for x in dx..<(width-dx) {
        let d = Int(src[y * width + x]) - Int(dst[y * stride + x])
        error += d * d
      }
    }
    return 10 * log10(Double((width-2*dx) * (height-2*dy) * 255 * 255) / Double(error))
  }

  // Serialize callbacks for a deterministic comparison with no encoder backlog.
  final class Result: @unchecked Sendable {
    var sample: CMSampleBuffer?
    var decoded: CVPixelBuffer?
    let done = DispatchSemaphore(value: 0)
    func wait() { precondition(done.wait(timeout: .now() + 3) == .success) }
  }

  static func run(_ page: CGContext, rate: Int, baseline: Bool, zoom: Bool = false) throws {
    let encoder = try Capture.encoder(width, height, 60, rate, true)
    var decoder: VTDecompressionSession?
    defer {
      VTCompressionSessionInvalidate(encoder)
      if let decoder { VTDecompressionSessionInvalidate(decoder) }
    }
    var cadence = FrameCadence()
    cadence.setIdleFPS(6)
    cadence.focused = zoom && !baseline
    let filter = FocusFilter()
    let focus = FocusRegion([250,250,750,750])!
    var costs = [Double]()
    var bytes = 0
    let last = try frame(page, end)
    let stop = Double(end) / 60
    let epoch = now()
    for i in 0...end + 1 {
      let t: Double
      if i <= end {
        t = Double(i) / 60
        precondition(cadence.shouldSubmitSample(at: t, meaningful: true, force: false))
      } else {
        t = baseline && !zoom ? stop + 1.0 / 6 : cadence.nextRepeat(at: stop, force: false)!
      }
      let image = i >= end ? last : try frame(page, i)
      let result = Result()
      let wait = epoch + t - now()
      if wait > 0 { Thread.sleep(forTimeInterval: wait) }
      let before = now()
      let input = zoom && !baseline ? filter.render(image, region: focus)! : image
      costs.append((now()-before)*1000)
      try check(VTCompressionSessionEncodeFrame(encoder, imageBuffer: input,
        presentationTimeStamp: CMTime(value: 1000 + Int64(t * 1000), timescale: 1000),
        duration: .invalid, frameProperties: nil, infoFlagsOut: nil
      ) { status, _, sample in
        precondition(status == noErr)
        result.sample = sample
        result.done.signal()
      })
      cadence.submitted(at: t, generation: cadence.pendingGeneration)
      result.wait()
      guard let sample = result.sample else { throw POSIXError(.EIO) }
      if decoder == nil {
        try check(VTDecompressionSessionCreate(allocator: nil, formatDescription: sample.formatDescription!,
          decoderSpecification: nil, imageBufferAttributes: [kCVPixelBufferPixelFormatTypeKey: format] as CFDictionary,
          outputCallback: nil, decompressionSessionOut: &decoder))
      }
      try check(VTDecompressionSessionDecodeFrame(decoder!, sampleBuffer: sample, flags: [], infoFlagsOut: nil) {
        status, _, decoded, _, _ in
        precondition(status == noErr)
        result.decoded = decoded
        result.done.signal()
      })
      result.wait()
      guard let decoded = result.decoded else { throw POSIXError(.EIO) }
      bytes += sample.totalSampleSize
      if i >= end {
        print(String(format: "%.1f Mb/s  +%.1f ms target  %.2f dB Y-PSNR  %d bytes",
          Double(rate)/1e6, (t-stop)*1000, psnr(decoded, page, center: zoom), sample.totalSampleSize))
      }
    }
    if zoom {
      print(String(format: "Zoom 2x, focus %@, %d bytes, filter median %.2f ms, p95 %.2f ms",
        baseline ? "off" : "on", bytes, costs.sorted()[costs.count/2], costs.sorted()[costs.count*95/100]))
    }
  }

  static func main() throws {
    let text = page()
    for rate in [8_100_000, 12_600_000] {
      try run(text, rate: rate, baseline: true, zoom: true)
      try run(text, rate: rate, baseline: false, zoom: true)
    }
    for rate in [18_000_000, 8_100_000] {
      try run(text, rate: rate, baseline: true)
      try run(text, rate: rate, baseline: false)
    }
  }
}
