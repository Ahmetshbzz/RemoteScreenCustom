import Foundation
import CoreVideo
import CoreMedia
import VideoToolbox

// Only synthetic pixels. Never starts ScreenCaptureKit or posts input.
@main struct SyntheticFrame {
  static func main() throws {
    let hevc = CommandLine.arguments.contains("--hevc")
    let hardware = CommandLine.arguments.contains("--hardware")
    let low = CommandLine.arguments.contains("--level93")
    let full = hevc || CommandLine.arguments.contains("--full")
    let width = low ? 1200 : full ? 2048 : 1280, height = low ? 750 : full ? 1280 : 800
    let encoder: VTCompressionSession
    do {
      encoder = try Capture.encoder(width, height, low ? 30 : 60, low ? 4_500_000 : hevc ? 13_500_000 : full ? 18_000_000 : 2_000_000, hardware, hevc: hevc)
    } catch {
      FileHandle.standardError.write(Data("Requested synthetic encoder unavailable\n".utf8))
      exit(77)
    }
    defer { VTCompressionSessionInvalidate(encoder) }
    var pixel: CVPixelBuffer?
    try check(CVPixelBufferCreate(nil, width, height,
      kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, nil, &pixel))
    guard let pixel else { fatalError("fixture") }
    CVPixelBufferLockBaseAddress(pixel, [])
    for plane in 0..<2 {
      let count = CVPixelBufferGetBytesPerRowOfPlane(pixel, plane)
        * CVPixelBufferGetHeightOfPlane(pixel, plane)
      let luminance=UInt8(CommandLine.arguments.dropFirst().first(where: { !$0.hasPrefix("--") }) ?? "70") ?? 70
      memset(CVPixelBufferGetBaseAddressOfPlane(pixel, plane), plane == 0 ? Int32(luminance) : 128, count)
    }
    CVPixelBufferUnlockBaseAddress(pixel, [])
    let flags = [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary
    try check(VTCompressionSessionEncodeFrame(encoder, imageBuffer: pixel,
      presentationTimeStamp: CMTime(seconds: 1, preferredTimescale: 1_000_000),
      duration: .invalid, frameProperties: flags, infoFlagsOut: nil
    ) { code, _, sample in
      if code == noErr, let sample,
         let data = packet(sample, now(), hardware, 0, 0, idle: true) {
        FileHandle.standardOutput.write(data)
      }
    })
    try check(VTCompressionSessionCompleteFrames(encoder, untilPresentationTimeStamp: .invalid))
  }
}
