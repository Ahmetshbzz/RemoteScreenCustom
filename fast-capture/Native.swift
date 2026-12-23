import AppKit
import CoreGraphics
import ApplicationServices
import ScreenCaptureKit
import UniformTypeIdentifiers
import ImageIO
import Darwin
import CoreMedia
import CoreVideo

func output(_ obj: [String:Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: obj), let line = String(data:data,encoding:.utf8) { print(line); fflush(stdout) }
}
func status() -> [String:Any] {
  return ["screenRecording":CGPreflightScreenCaptureAccess(), "accessibility":AXIsProcessTrusted()]
}
// Keep only the newest complete JPEG in memory. ScreenCaptureKit drives
// capture independently of socket calls; no frame backlog or file writes.
final class LatestFrame: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private let lock = NSLock()
  private var frame: [String:Any]?
  private var stamp: UInt64 = 0
  private var failed = false
  let queue = DispatchQueue(label:"local.aras.remotescreencapture.frames",qos:.userInitiated)
  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, CMSampleBufferIsValid(sample), let pixel = CMSampleBufferGetImageBuffer(sample) else {return}
    if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample,createIfNecessary:false) as? [[SCStreamFrameInfo:Any]],
      let raw = attachments.first?[.status] as? Int, SCFrameStatus(rawValue:raw) != .complete {return}
    guard CVPixelBufferGetPixelFormatType(pixel)==kCVPixelFormatType_32BGRA,
      CVPixelBufferLockBaseAddress(pixel,.readOnly)==kCVReturnSuccess else {return}
    defer { CVPixelBufferUnlockBaseAddress(pixel,.readOnly) }
    guard let base=CVPixelBufferGetBaseAddress(pixel) else {return}
    let width=CVPixelBufferGetWidth(pixel),height=CVPixelBufferGetHeight(pixel),stride=CVPixelBufferGetBytesPerRow(pixel)
    // CPU-only conversion is reliable on a virtual display without GPU/Metal.
    let bytes=Data(bytes:base,count:stride*height)
    guard let provider=CGDataProvider(data:bytes as CFData),
      let cg=CGImage(width:width,height:height,bitsPerComponent:8,bitsPerPixel:32,bytesPerRow:stride,
        space:CGColorSpace(name:CGColorSpace.sRGB)!,bitmapInfo:[.byteOrder32Little,CGBitmapInfo(rawValue:CGImageAlphaInfo.premultipliedFirst.rawValue)],
        provider:provider,decode:nil,shouldInterpolate:false,intent:.defaultIntent) else {return}
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data,UTType.jpeg.identifier as CFString,1,nil) else {return}
    CGImageDestinationAddImage(dest,cg,[kCGImageDestinationLossyCompressionQuality:0.80] as CFDictionary)
    guard CGImageDestinationFinalize(dest) else {return}
    let next:[String:Any] = ["ok":true,"mime":"image/jpeg","data":data.base64EncodedString(),"width":cg.width,"height":cg.height]
    lock.lock();frame=next;stamp=DispatchTime.now().uptimeNanoseconds;lock.unlock()
  }
  func stream(_ stream: SCStream, didStopWithError error: any Error) {
    lock.lock();failed=true;frame=nil;lock.unlock()
  }
  func snapshot() -> ([String:Any]?, Bool) {
    lock.lock();defer{lock.unlock()}
    return (frame,failed)
  }
  func clear() {
    lock.lock();frame=nil;failed=true;lock.unlock()
  }
}
actor ContinuousCapture {
  private var stream: SCStream?
  private var sink: LatestFrame?
  private var displayID: CGDirectDisplayID?
  private var requestedAt: UInt64 = 0
  private var idleTask: Task<Void,Never>?
  func stop() async {
    idleTask?.cancel();idleTask=nil
    let old = stream
    let oldSink = sink
    stream=nil;sink=nil;displayID=nil
    if let old {try? await old.stopCapture()}
    oldSink?.clear()
  }
  private func expireIfIdle() async -> Bool {
    if DispatchTime.now().uptimeNanoseconds - requestedAt > 2_000_000_000 {
      idleTask=nil
      await stop()
      return true
    }
    return false
  }
  private func start(_ id:CGDirectDisplayID) async throws {
    let source = try await SCShareableContent.excludingDesktopWindows(false,onScreenWindowsOnly:true)
    guard let display = source.displays.first(where: {$0.displayID == id}) else {throw POSIXError(.ENODEV)}
    let conf = SCStreamConfiguration()
    conf.width = min(display.width,1920)
    conf.height = max(1,Int(round(Double(display.height)*Double(conf.width)/Double(display.width))))
    conf.showsCursor = true
    conf.minimumFrameInterval = CMTime(value:1,timescale:24)
    conf.queueDepth = 3
    conf.pixelFormat = kCVPixelFormatType_32BGRA
    let f = LatestFrame()
    let s = SCStream(filter:SCContentFilter(display:display,excludingWindows:[]),configuration:conf,delegate:f)
    try s.addStreamOutput(f,type:.screen,sampleHandlerQueue:f.queue)
    try await s.startCapture()
    stream=s;sink=f;displayID=id
    idleTask=Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for:.milliseconds(500))
        if Task.isCancelled {return}
        guard let self else {return}
        if await self.expireIfIdle(){return}
      }
    }
  }
  func frame(_ id:CGDirectDisplayID) async throws -> [String:Any] {
    requestedAt=DispatchTime.now().uptimeNanoseconds
    if stream == nil || displayID != id || sink?.snapshot().1 == true {
      await stop()
      try await start(id)
    }
    // The usual path merely reads an already encoded JPEG. A fresh stream
    // may need a fraction of a second to deliver its first complete frame.
    for _ in 0..<40 {
      if let value=sink?.snapshot().0 {return value}
      if sink?.snapshot().1 == true {break}
      try await Task.sleep(for:.milliseconds(20))
    }
    return ["ok":false,"error":"stream frame unavailable"]
  }
}
let capture = ContinuousCapture()
func result(_ obj: [String:Any]) -> [String:Any] { obj }
func handle(_ req: [String:Any]) async throws -> [String:Any] {
  let permissions = status()
  let action = req["action"] as? String ?? ""
  if action == "status" { return ["ok":true, "permissions":permissions, "captureMode":"stream-jpeg", "maxFrameRate":24] }
  guard CGPreflightScreenCaptureAccess(), AXIsProcessTrusted() else { await capture.stop(); return ["ok":false,"error":"permission-required","permissions":permissions] }
  let displayID = CGMainDisplayID()
  let bounds = CGDisplayBounds(displayID)
  if action == "frame" {
    return try await capture.frame(displayID)
  }
  guard action == "input" else {return ["ok":false,"error":"unknown action"]}
  let kind = req["kind"] as? String ?? ""
  if kind == "text" {
    guard let text = req["text"] as? String, text.utf16.count <= 512 else {return ["ok":false,"error":"bad text"]}
    for scalar in text.unicodeScalars {
      var units = Array(String(scalar).utf16)
      for isDown in [true,false] {
        let event = CGEvent(keyboardEventSource:nil,virtualKey:0,keyDown:isDown)
        event?.keyboardSetUnicodeString(stringLength:units.count,unicodeString:&units)
        event?.post(tap:.cghidEventTap)
      }
    }
  } else if kind == "key" {
    let codes:[String:CGKeyCode] = ["Backspace":51,"Enter":36,"Escape":53,"Tab":48,"ArrowLeft":123,"ArrowRight":124,"ArrowDown":125,"ArrowUp":126,"Delete":117,"Space":49]
    guard let key = req["key"] as? String, let code = codes[key] else {return ["ok":false,"error":"bad key"]}
    for isDown in [true,false] { CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:isDown)?.post(tap:.cghidEventTap) }
  } else {
    guard let x = req["x"] as? Double, let y = req["y"] as? Double,
      x.isFinite,y.isFinite,(0...1).contains(x),(0...1).contains(y) else { return ["ok":false,"error":"bad point"] }
    let point = CGPoint(x:bounds.minX+x*max(0,bounds.width-1),y:bounds.minY+y*max(0,bounds.height-1))
    let source = CGEventSource(stateID:.hidSystemState)
    if kind == "tap" {
      for type in [CGEventType.mouseMoved,.leftMouseDown,.leftMouseUp] {CGEvent(mouseEventSource:source,mouseType:type,mouseCursorPosition:point,mouseButton:.left)?.post(tap:.cghidEventTap)}
    } else if kind == "right" {
      for type in [CGEventType.rightMouseDown,.rightMouseUp] {CGEvent(mouseEventSource:source,mouseType:type,mouseCursorPosition:point,mouseButton:.right)?.post(tap:.cghidEventTap)}
    } else if kind == "scroll" {
      guard let dy = req["dy"] as? Int, (-100...100).contains(dy) else {return ["ok":false,"error":"bad scroll"]}
      CGEvent(mouseEventSource:source,mouseType:.mouseMoved,mouseCursorPosition:point,mouseButton:.left)?.post(tap:.cghidEventTap)
      CGEvent(scrollWheelEvent2Source:source,units:.line,wheelCount:1,wheel1:Int32(dy),wheel2:0,wheel3:0)?.post(tap:.cghidEventTap)
    } else if kind == "drag" {
      guard let endX = req["endX"] as? Double, let endY = req["endY"] as? Double,(0...1).contains(endX),(0...1).contains(endY) else {return ["ok":false,"error":"bad drag"]}
      let end = CGPoint(x:bounds.minX+endX*max(0,bounds.width-1),y:bounds.minY+endY*max(0,bounds.height-1))
      CGEvent(mouseEventSource:source,mouseType:.leftMouseDown,mouseCursorPosition:point,mouseButton:.left)?.post(tap:.cghidEventTap)
      CGEvent(mouseEventSource:source,mouseType:.leftMouseDragged,mouseCursorPosition:end,mouseButton:.left)?.post(tap:.cghidEventTap)
      CGEvent(mouseEventSource:source,mouseType:.leftMouseUp,mouseCursorPosition:end,mouseButton:.left)?.post(tap:.cghidEventTap)
    } else {return ["ok":false,"error":"bad input"]}
  }
  return ["ok":true]
}
func socketConnection(_ path: String) throws -> Int32 {
  let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
  guard fd >= 0 else { throw POSIXError(.EIO) }
  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  let bytes = Array(path.utf8CString)
  guard bytes.count <= MemoryLayout.size(ofValue:address.sun_path) else { Darwin.close(fd); throw POSIXError(.ENAMETOOLONG) }
  withUnsafeMutableBytes(of:&address.sun_path) { dest in bytes.withUnsafeBytes { src in dest.copyBytes(from:src) } }
  address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
  let ret = withUnsafePointer(to:&address) { ptr in ptr.withMemoryRebound(to:sockaddr.self,capacity:1) { Darwin.connect(fd,$0,socklen_t(MemoryLayout<sockaddr_un>.size)) } }
  guard ret == 0 else { Darwin.close(fd); throw POSIXError(.ECONNREFUSED) }
  return fd
}
func response(_ line: String) async -> [String:Any] {
  do {
    guard let data = line.data(using:.utf8), let req = try JSONSerialization.jsonObject(with:data) as? [String:Any] else { return ["ok":false,"error":"invalid"] }
    return try await handle(req)
  } catch { return ["ok":false,"error":"native operation failed"] }
}
@main struct Native {
  static func main() async {
    let args = CommandLine.arguments
    if args.count == 3 && args[1] == "--socket" {
      do {
        let fd = try socketConnection(args[2])
        guard let reader = fdopen(fd, "r"), let writer = fdopen(dup(fd), "w") else { return }
        defer { fclose(reader); fclose(writer) }
        var buf = [CChar](repeating:0,count:32768)
        while fgets(&buf,Int32(buf.count),reader) != nil {
          let line = String(cString:buf)
          let reply = await response(line)
          if let data = try? JSONSerialization.data(withJSONObject:reply), let str = String(data:data,encoding:.utf8) { fputs(str+"\n",writer);fflush(writer) }
        }
      } catch { return }
    } else {
      while let line = readLine() { output(await response(line)) }
    }
  }
}
