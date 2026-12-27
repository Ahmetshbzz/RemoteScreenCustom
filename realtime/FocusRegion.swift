import Accelerate
import CoreVideo
import Foundation

// Normalized thousandths, rounded outwards by the viewer. No screen pixels
// are retained here. Pad the view so a short pan stays inside sharp content.
struct FocusRegion: Equatable, Sendable {
  let left: Int, top: Int, right: Int, bottom: Int
  init?(_ bounds: [Int]) {
    guard bounds.count == 4, bounds.allSatisfy({ (0...1000).contains($0) }),
      bounds[0] < bounds[2], bounds[1] < bounds[3] else { return nil }
    left = max(0, bounds[0] - 50)
    top = max(0, bounds[1] - 50)
    right = min(1000, bounds[2] + 50)
    bottom = min(1000, bounds[3] + 50)
    guard (right-left)*(bottom-top) <= 800_000 else { return nil }
  }
}

// Reduce offscreen high-frequency luma only under bitrate pressure. The
// visible rectangle and all color samples come straight from ScreenCaptureKit.
// Never mutate an SCK surface or block waiting for a buffer.
final class FocusFilter {
  private var pool: CVPixelBufferPool?
  private var width = 0, height = 0
  func reset() { pool = nil }
  func render(_ source: CVPixelBuffer, region: FocusRegion) -> CVPixelBuffer? {
    let w = CVPixelBufferGetWidth(source), h = CVPixelBufferGetHeight(source)
    let format = CVPixelBufferGetPixelFormatType(source)
    guard format == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, w >= 16, h >= 16,
          w % 2 == 0, h % 2 == 0, CVPixelBufferGetPlaneCount(source) == 2 else { return nil }
    if width != w || height != h || pool == nil {
      pool = nil
      let attrs: [CFString: Any] = [kCVPixelBufferWidthKey: w, kCVPixelBufferHeightKey: h,
        kCVPixelBufferPixelFormatTypeKey: format, kCVPixelBufferIOSurfacePropertiesKey: [:]]
      guard CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &pool) == 0 else { return nil }
      width = w
      height = h
    }
    var dest: CVPixelBuffer?
    guard let pool, CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(nil, pool,
      [kCVPixelBufferPoolAllocationThresholdKey: 2] as CFDictionary, &dest) == 0,
      let dest, CVPixelBufferLockBaseAddress(source, .readOnly) == 0 else { return nil }
    defer { CVPixelBufferUnlockBaseAddress(source, .readOnly) }
    guard CVPixelBufferLockBaseAddress(dest, []) == 0 else { return nil }
    defer { CVPixelBufferUnlockBaseAddress(dest, []) }
    CVBufferRemoveAllAttachments(dest)
    CVBufferPropagateAttachments(source, dest)
    for plane in 0...1 {
      guard let src = CVPixelBufferGetBaseAddressOfPlane(source, plane),
            let dst = CVPixelBufferGetBaseAddressOfPlane(dest, plane) else { return nil }
      let from = CVPixelBufferGetBytesPerRowOfPlane(source, plane)
      let to = CVPixelBufferGetBytesPerRowOfPlane(dest, plane)
      guard min(from, to) >= w else { return nil }
      if plane == 0 {
        var input = vImage_Buffer(data: src, height: UInt(h), width: UInt(w), rowBytes: from)
        var output = vImage_Buffer(data: dst, height: UInt(h), width: UInt(w), rowBytes: to)
        guard vImageBoxConvolve_Planar8(&input, &output, nil, 0, 0, 23, 23, 0,
          vImage_Flags(kvImageEdgeExtend)) == kvImageNoError else { return nil }
        let x = region.left*w/1000, end = (region.right*w+999)/1000
        for row in (region.top*h/1000)..<((region.bottom*h+999)/1000) {
          memcpy(dst + row*to + x, src + row*from + x, end-x)
        }
      } else {
        for row in 0..<(h/2) { memcpy(dst + row*to, src + row*from, w) }
      }
    }
    return dest
  }
}
