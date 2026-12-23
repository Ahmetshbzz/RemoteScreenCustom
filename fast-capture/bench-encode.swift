// Synthetic image only, never calls screen capture or Accessibility.
import Foundation
import CoreGraphics
import UniformTypeIdentifiers
import ImageIO
let width=1920,height=1080,stride=1920*4
var synthetic=Data(count:stride*height)
synthetic.withUnsafeMutableBytes { raw in
  let b=raw.bindMemory(to:UInt8.self)
  for y in 0..<height {
    for x in 0..<width {
      let i=y*stride+x*4
      b[i]=UInt8(x*255/width);b[i+1]=UInt8(y*255/height);b[i+2]=UInt8((x+y)%200);b[i+3]=255
    }
  }
}
var times=[Double](),sizes=[Int]()
for i in 0..<62 {
  let start=DispatchTime.now().uptimeNanoseconds
  autoreleasepool {
    let bytes=synthetic.withUnsafeBytes { Data(bytes:$0.baseAddress!,count:$0.count) }
    let provider=CGDataProvider(data:bytes as CFData)!
    let cg=CGImage(width:width,height:height,bitsPerComponent:8,bitsPerPixel:32,bytesPerRow:stride,space:CGColorSpace(name:CGColorSpace.sRGB)!,bitmapInfo:[.byteOrder32Little,CGBitmapInfo(rawValue:CGImageAlphaInfo.premultipliedFirst.rawValue)],provider:provider,decode:nil,shouldInterpolate:false,intent:.defaultIntent)!
    let data=NSMutableData()
    let dest=CGImageDestinationCreateWithData(data,UTType.jpeg.identifier as CFString,1,nil)!
    CGImageDestinationAddImage(dest,cg,[kCGImageDestinationLossyCompressionQuality:0.80] as CFDictionary)
    precondition(CGImageDestinationFinalize(dest))
    _=data.base64EncodedString()
    if i>=2 {sizes.append(data.length)}
  }
  if i>=2 {times.append(Double(DispatchTime.now().uptimeNanoseconds-start)/1e6)}
}
times.sort()
print("synthetic 1920×1080 JPEG+base64, sample count \(times.count), p50 \(String(format:"%.2f",times[times.count/2])) ms, p95 \(String(format:"%.2f",times[Int(Double(times.count-1)*0.95)])) ms, mean jpeg bytes \(sizes.reduce(0,+)/sizes.count)")
