// Manual latency target. No screen access or input injection.
import AppKit

final class Target: NSView {
  var bright = false
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    bright.toggle()
    needsDisplay = true
    print("down")
  }
  override func mouseDragged(with event: NSEvent) { print("drag") }
  override func mouseUp(with event: NSEvent) { print("up") }
  override func scrollWheel(with event: NSEvent) { print("scroll") }
  override func draw(_ dirtyRect: NSRect) {
    (bright ? NSColor.white : NSColor.black).setFill()
    bounds.fill()
    NSColor.systemOrange.setFill()
    NSRect(x: (sin(CACurrentMediaTime() * 4) + 1) * 440, y: 30, width: 200, height: 170).fill()
  }
}
let app = NSApplication.shared
let window = NSWindow(
  contentRect: NSRect(x: 40, y: 40, width: 1160, height: 690), styleMask: [.titled, .closable],
  backing: .buffered, defer: false)
window.title = "Remote Screen • Tık testi"
window.isReleasedWhenClosed = false
let view = Target(frame: window.contentView!.bounds)
window.contentView = view
window.orderFrontRegardless()
let start = CACurrentMediaTime()
Timer.scheduledTimer(withTimeInterval: 1 / 60, repeats: true) { _ in
  view.needsDisplay = true
  if !window.isVisible || CACurrentMediaTime() - start > 120 { exit(0) }
}
app.run()
