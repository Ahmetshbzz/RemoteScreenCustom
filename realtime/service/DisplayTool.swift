import CoreGraphics
import Foundation

// Run in the logged-in GUI session, without opening a capture stream.
@main struct DisplayTool {
  static func main() {
    guard CommandLine.arguments.count == 2 else { exit(64) }
    let preference = CommandLine.arguments[1]
    guard ["2048x1280", "1920x1200", "keep"].contains(preference) else { exit(64) }
    if preference != "keep" { prepareDisplayMode(preference) }
    guard let actual = CGDisplayCopyDisplayMode(CGMainDisplayID()) else { exit(1) }
    print("\(actual.pixelWidth)x\(actual.pixelHeight)")
  }
}
