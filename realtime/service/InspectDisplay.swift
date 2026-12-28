// Read-only verification. Pixel size alone cannot distinguish 1x from Retina.
import CoreGraphics
import Foundation

guard let mode = CGDisplayCopyDisplayMode(CGMainDisplayID()) else { exit(1) }
print("\(mode.pixelWidth)x\(mode.pixelHeight) \(mode.width)x\(mode.height) \(mode.refreshRate)")
