// Run standalone with Clipboard.swift. Uses only its own temporary test window.
import AppKit

@main struct PasteFieldTest {
  @MainActor static func main() {
    let text = "Türkçe İı şçğ \n✅"
    if let id = CommandLine.arguments.dropFirst().first.flatMap(Int32.init) {
      guard id == getppid(), NSWorkspace.shared.frontmostApplication?.processIdentifier == id else {
        exit(4)
      }
      exit(insertSelectedText(text, target: id) == true ? 0 : 5)
    }
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let window = NSWindow(
      contentRect: NSRect(x: 100, y: 160, width: 450, height: 160),
      styleMask: [.titled], backing: .buffered, defer: false)
    window.title = "Remote Screen • Pano testi"
    let field = NSTextView(frame: window.contentView!.bounds)
    window.contentView = field
    field.string = "öncesi | sonrası"
    field.setSelectedRange(NSRange(location: 7, length: 1))
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(field)
    app.activate(ignoringOtherApps: true)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) {
      let p = Process()
      p.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
      p.arguments = [String(getpid())]
      p.terminationHandler = { proc in
        DispatchQueue.main.async {
          print("child", proc.terminationStatus)
          let ok = field.string == "öncesi " + text + " sonrası"
          print("Native selection insertion:", ok)
          exit(ok ? 0 : 1)
        }
      }
      try! p.run()
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { exit(3) }
    app.run()
  }
}
