import CoreGraphics
@main struct Check {
  static func main() {
    let d = CGMainDisplayID()
    let opts = [kCGDisplayShowDuplicateLowResolutionModes as String:true] as CFDictionary
    let modes = CGDisplayCopyAllDisplayModes(d, opts) as! [CGDisplayMode]
    let current = CGDisplayCopyDisplayMode(d)!
    precondition(preferredDisplayMode([]) == nil)
    precondition(preferredDisplayMode(modes, preference: "keep") == nil)
    precondition(!prepareDisplayMode("keep"))
    precondition(preferredDisplayMode(modes.filter { $0.pixelWidth == $0.width }) == nil)
    if let legacy = preferredDisplayMode(modes, preference: "1920x1200") {
      precondition(legacy.pixelWidth == 1920 && legacy.pixelHeight == 1200)
    }
    if let retina = preferredDisplayMode(modes) {
      precondition(retina.width == 1024 && retina.height == 640)
      precondition(retina.pixelWidth == 2048 && retina.pixelHeight == 1280)
      if current.ioDisplayModeID == retina.ioDisplayModeID {
        precondition(prepareDisplayMode("2048x1280"))
      }
    }
    precondition(CGDisplayCopyDisplayMode(d)!.ioDisplayModeID == current.ioDisplayModeID)
    print("PASS Retina selection, legacy, keep and unavailable modes")
  }
}
