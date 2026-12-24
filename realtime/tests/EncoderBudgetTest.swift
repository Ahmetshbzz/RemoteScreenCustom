import Foundation
import CoreVideo
import CoreMedia
import VideoToolbox

// Real VideoToolbox bitrate change, using deterministic synthetic pixels.
// No ScreenCaptureKit, desktop input or live video.
@main struct EncoderBudgetTest {
  static func main() throws {
    let width=640,height=400,fps=30,rate=1_200_000
    let encoder=try Capture.encoder(width,height,fps,rate,false)
    defer {VTCompressionSessionInvalidate(encoder)}
    final class Totals: @unchecked Sendable {
      let lock=NSLock()
      var frames=[0,0],bytes=[0,0],errors=0
    }
    let totals=Totals()
    func pixels(_ index:Int)->CVPixelBuffer {
      var pixel:CVPixelBuffer?
      precondition(CVPixelBufferCreate(nil,width,height,kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,nil,&pixel)==kCVReturnSuccess)
      guard let pixel else {fatalError("fixture")}
      CVPixelBufferLockBaseAddress(pixel,[])
      let y=CVPixelBufferGetBaseAddressOfPlane(pixel,0)!.assumingMemoryBound(to:UInt8.self)
      let pitch=CVPixelBufferGetBytesPerRowOfPlane(pixel,0)
      var seed=UInt32(index+1)
      for row in 0..<height {
        for col in 0..<width {
          seed=1664525 &* seed &+ 1013904223
          y[row*pitch+col]=UInt8(16+((seed>>24)%220))
        }
      }
      memset(CVPixelBufferGetBaseAddressOfPlane(pixel,1),128,
        CVPixelBufferGetBytesPerRowOfPlane(pixel,1)*CVPixelBufferGetHeightOfPlane(pixel,1))
      CVPixelBufferUnlockBaseAddress(pixel,[])
      return pixel
    }
    for phase in 0..<2 {
      if phase==1 {
        try check(VTSessionSetProperty(encoder,key:kVTCompressionPropertyKey_AverageBitRate,
          value:(rate*45/100) as CFNumber))
      }
      for i in 0..<90 {
        let pixel=pixels(i)
        let pts=CMTime(value:Int64(phase*90+i),timescale:Int32(fps))
        try check(VTCompressionSessionEncodeFrame(encoder,imageBuffer:pixel,presentationTimeStamp:pts,
          duration:CMTime(value:1,timescale:Int32(fps)),frameProperties:nil,infoFlagsOut:nil
        ){ code,_,sample in
          totals.lock.lock();defer{totals.lock.unlock()}
          guard code==noErr,let block=sample?.dataBuffer else{totals.errors+=1;return}
          if i>=30 {
            totals.frames[phase]+=1
            totals.bytes[phase]+=CMBlockBufferGetDataLength(block)
          }
        })
      }
      try check(VTCompressionSessionCompleteFrames(encoder,untilPresentationTimeStamp:.invalid))
    }
    precondition(totals.errors==0&&totals.frames==[60,60])
    let actual=totals.bytes.map{Double($0*8)/2/1e6}
    print(String(format:"VT 100%% %.3f Mb/s, 45%% %.3f Mb/s (%d/%d measured frames); %.1f%% fewer encoded bytes",
      actual[0],actual[1],totals.frames[0],totals.frames[1],(1-actual[1]/actual[0])*100))
    precondition(actual[1]<actual[0],"Configured bitrate did not lower encoded payload in this fixture")
  }
}
