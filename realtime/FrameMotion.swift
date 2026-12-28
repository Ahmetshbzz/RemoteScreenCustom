import CoreVideo

// ScreenCaptureKit can mark a freshly composited but visually identical
// surface "complete". Sample the NV12 image before declaring motion. Only
// a coarse, in-memory comparison is retained; no pixels or signatures logged.
final class FrameMotion {
  // One packed YUV sample per grid cell. Keep only the last accepted grid.
  private var reference = [UInt32]()
  private var width = 0, height = 0
  private let stride = 8
  // Below the full-motion threshold, distinguish a short text update from
  // a blinking caret. The cadence coalesces these changes at a lower rate.
  private(set) var localizedChange = false

  func reset() {
    localizedChange = false
    reference.removeAll(keepingCapacity: true)
    width = 0
    height = 0
  }

  func changed(_ image: CVPixelBuffer) -> Bool {
    localizedChange = false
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
    let first = width != w || height != h || reference.count != count
    if reference.count != count { reference = [UInt32](repeating: 0, count: count) }
    let yPtr = yPlane.assumingMemoryBound(to: UInt8.self)
    let uvPtr = uvPlane.assumingMemoryBound(to: UInt8.self)
    let limit = max(6, (count + 499) / 500)
    let step = stride
    let accepted = reference.withUnsafeMutableBufferPointer { grid -> Bool in
      // Identical samples need one equality check and no writes. On motion
      // stop comparing at the threshold and refresh the entire reference.
      // Never refresh just the changed cells: subthreshold deltas accumulate.
      if !first {
        var altered = 0
        compare: for row in 0..<rows {
          let y = min(h - 1, row * step + step / 2)
          let yLine = yPtr + y * yPitch
          let uvLine = uvPtr + (y / 2) * uvPitch
          for col in 0..<cols {
            let x = min(w - 1, col * step + step / 2)
            let uv = (x / 2) * 2
            let l = yLine[x], u = uvLine[uv], v = uvLine[uv + 1]
            let prior = grid[row * cols + col]
            if prior == Self.pack(l, u, v) { continue }
            if abs(Int(l) - Int(prior & 255)) >= 12
              || abs(Int(u) - Int((prior >> 8) & 255)) >= 12
              || abs(Int(v) - Int(prior >> 16)) >= 12 {
              altered += 1
              if altered >= limit { break compare }
            }
          }
        }
        if altered < 6 { return false }
        localizedChange = altered < limit
      }
      for row in 0..<rows {
        let y = min(h - 1, row * step + step / 2)
        let yLine = yPtr + y * yPitch
        let uvLine = uvPtr + (y / 2) * uvPitch
        for col in 0..<cols {
          let x = min(w - 1, col * step + step / 2)
          let uv = (x / 2) * 2
          grid[row * cols + col] = Self.pack(yLine[x], uvLine[uv], uvLine[uv + 1])
        }
      }
      return true
    }
    if accepted { width = w; height = h }
    return accepted && !localizedChange
  }

  private static func pack(_ l: UInt8, _ u: UInt8, _ v: UInt8) -> UInt32 {
    UInt32(l) | UInt32(u) << 8 | UInt32(v) << 16
  }
}
