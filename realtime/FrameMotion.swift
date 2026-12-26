import CoreVideo

// ScreenCaptureKit can mark a freshly composited but visually identical
// surface "complete". Sample the NV12 image before declaring motion. Only
// a coarse, in-memory comparison is retained; no pixels or signatures logged.
final class FrameMotion {
  private var reference = [UInt8]()
  private var samples = [UInt8]()
  private var width = 0, height = 0
  private let stride = 8

  func reset() {
    reference.removeAll(keepingCapacity: true)
    width = 0
    height = 0
  }

  func changed(_ image: CVPixelBuffer) -> Bool {
    let format = CVPixelBufferGetPixelFormatType(image)
    guard format == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        || format == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
      CVPixelBufferGetPlaneCount(image) == 2,
      CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess
    else {
      reset()
      return true // Preserve full responsiveness if the format cannot be sampled.
    }
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    guard let yPlane = CVPixelBufferGetBaseAddressOfPlane(image, 0),
      let uvPlane = CVPixelBufferGetBaseAddressOfPlane(image, 1)
    else { reset(); return true }
    let w = CVPixelBufferGetWidthOfPlane(image, 0)
    let h = CVPixelBufferGetHeightOfPlane(image, 0)
    let yPitch = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
    let uvPitch = CVPixelBufferGetBytesPerRowOfPlane(image, 1)
    guard w >= 2, h >= 2, yPitch >= w,
      CVPixelBufferGetWidthOfPlane(image, 1) >= (w + 1) / 2,
      CVPixelBufferGetHeightOfPlane(image, 1) >= (h + 1) / 2,
      uvPitch >= 2 * ((w + 1) / 2)
    else { reset(); return true }
    let cols = (w + stride - 1) / stride
    let rows = (h + stride - 1) / stride
    let count = cols * rows
    let first = width != w || height != h || reference.count != count * 3
    if samples.count != count * 3 { samples = [UInt8](repeating: 0, count: count * 3) }
    let yPtr = yPlane.assumingMemoryBound(to: UInt8.self)
    let uvPtr = uvPlane.assumingMemoryBound(to: UInt8.self)
    var altered = 0
    var index = 0
    // Compare both luminance and chroma so equal-luma colour changes count.
    // Cumulative changes are compared with the last meaningful reference.
    for row in 0..<rows {
      let y = min(h - 1, row * stride + stride / 2)
      let yLine = yPtr + y * yPitch
      let uvLine = uvPtr + (y / 2) * uvPitch
      for col in 0..<cols {
        let x = min(w - 1, col * stride + stride / 2)
        let uv = (x / 2) * 2
        let luminance = yLine[x], u = uvLine[uv], v = uvLine[uv + 1]
        samples[index] = luminance
        samples[index + 1] = u
        samples[index + 2] = v
        if !first && (
          abs(Int(luminance) - Int(reference[index])) >= 12
          || abs(Int(u) - Int(reference[index + 1])) >= 12
          || abs(Int(v) - Int(reference[index + 2])) >= 12
        ) { altered += 1 }
        index += 3
      }
    }
    // Small isolated changes (clock, caret, noise) are still sent by the
    // idle full-frame heartbeat. Input makes even those changes immediate.
    let meaningful = first || altered >= max(6, (count + 499) / 500)
    if meaningful {
      swap(&reference, &samples)
      width = w
      height = h
    }
    return meaningful
  }
}
