import Foundation
import CoreVideo
import CoreMedia
import VideoToolbox

// Only synthetic pixels. Never starts ScreenCaptureKit or posts input.
@main struct SyntheticFrame {
  static func main() throws {
    let width = 1280, height = 800
    let encoder = try Capture.encoder(width, height, 60, 2_000_000, false)
    defer { VTCompressionSessionInvalidate(encoder) }
    var pixel: CVPixelBuffer?
    try check(CVPixelBufferCreate(nil, width, height,
      kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, nil, &pixel))
    guard let pixel else { fatalError("fixture") }
    CVPixelBufferLockBaseAddress(pixel, [])
    for plane in 0..<2 {
      let count = CVPixelBufferGetBytesPerRowOfPlane(pixel, plane)
        * CVPixelBufferGetHeightOfPlane(pixel, plane)
      let luminance=UInt8(CommandLine.arguments.dropFirst().first ?? "70") ?? 70
      memset(CVPixelBufferGetBaseAddressOfPlane(pixel, plane), plane == 0 ? Int32(luminance) : 128, count)
    }
    CVPixelBufferUnlockBaseAddress(pixel, [])
    let flags = [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary
    try check(VTCompressionSessionEncodeFrame(encoder, imageBuffer: pixel,
      presentationTimeStamp: CMTime(seconds: 1, preferredTimescale: 1_000_000),
      duration: .invalid, frameProperties: flags, infoFlagsOut: nil
    ) { code, _, sample in
      if code == noErr, let sample,
         let data = packet(sample, now(), false, 0, 0, idle: true) {
        FileHandle.standardOutput.write(data)
      }
    })
    try check(VTCompressionSessionCompleteFrames(encoder, untilPresentationTimeStamp: .invalid))
  }
}
