import CoreGraphics
@main struct Check {
 static func main() {
  let d=CGMainDisplayID(), opts=[kCGDisplayShowDuplicateLowResolutionModes as String:true] as CFDictionary
  let modes=CGDisplayCopyAllDisplayModes(d,opts) as! [CGDisplayMode]
  let expected=preferredDisplayMode(modes)
  precondition(preferredDisplayMode([])==nil)
  guard let expected else { print("SKIP 1920x1200 unavailable; display unchanged"); return }
  precondition(expected.pixelWidth==1920 && expected.pixelHeight==1200)
  let original=CGDisplayCopyDisplayMode(d)!.ioDisplayModeID
  precondition(!prepareDisplayMode("keep"))
  precondition(CGDisplayCopyDisplayMode(d)!.ioDisplayModeID==original)
  let before=CGDisplayCopyDisplayMode(d)!
  guard before.pixelWidth==1920 && before.pixelHeight==1200 else { print("SKIP active Retina mode not set; no display change"); return }
  precondition(prepareDisplayMode("1920x1200"))
  let m=CGDisplayCopyDisplayMode(d)!
  precondition(m.pixelWidth==1920 && m.pixelHeight==1200)
  print("PASS selected Retina mode logical \(expected.width)x\(expected.height), actual \(m.pixelWidth)x\(m.pixelHeight); keep and unavailable paths verified")
 }
}
