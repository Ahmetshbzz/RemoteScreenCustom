import AppKit
import CoreGraphics
import ApplicationServices
import ScreenCaptureKit
import UniformTypeIdentifiers
import ImageIO
import Darwin

func output(_ obj: [String:Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: obj), let line = String(data:data,encoding:.utf8) { print(line); fflush(stdout) }
}
func status() -> [String:Any] {
  return ["screenRecording":CGPreflightScreenCaptureAccess(), "accessibility":AXIsProcessTrusted()]
}
func result(_ obj: [String:Any]) -> [String:Any] { obj }
func handle(_ req: [String:Any]) async throws -> [String:Any] {
  let permissions = status()
  let action = req["action"] as? String ?? ""
  if action == "status" { return ["ok":true, "permissions":permissions] }
  guard CGPreflightScreenCaptureAccess(), AXIsProcessTrusted() else { return ["ok":false,"error":"permission-required","permissions":permissions] }
  let displayID = CGMainDisplayID()
  let bounds = CGDisplayBounds(displayID)
  if action == "frame" {
    let source = try await SCShareableContent.excludingDesktopWindows(false,onScreenWindowsOnly:true)
    guard let display = source.displays.first(where: {$0.displayID == displayID}) else { return ["ok":false,"error":"main display unavailable"] }
    let conf = SCStreamConfiguration()
    conf.width = min(display.width, 1920)
    conf.height = max(1, Int(round(Double(display.height) * Double(conf.width) / Double(display.width))))
    conf.showsCursor = true
    let filter = SCContentFilter(display: display, excludingWindows: [])
    let img = try await SCScreenshotManager.captureImage(contentFilter:filter,configuration:conf)
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {return ["ok":false,"error":"jpeg-encoding"]}
    CGImageDestinationAddImage(dest,img,[kCGImageDestinationLossyCompressionQuality:0.80] as CFDictionary)
    guard CGImageDestinationFinalize(dest) else {return ["ok":false,"error":"jpeg-encoding"]}
    return ["ok":true,"mime":"image/jpeg","data":data.base64EncodedString(),"width":img.width,"height":img.height]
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
