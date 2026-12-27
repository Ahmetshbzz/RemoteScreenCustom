import AppKit
import Foundation

@main struct RemoteScreenPanel {
  static func main() throws {
    let app = NSApplication.shared
    let home = FileManager.default.homeDirectoryForCurrentUser
    let directory = home.appendingPathComponent("Library/Application Support/RemoteScreenCustom")
    let serverURL = directory.appendingPathComponent("bin/remote-screen")
    // Screen Recording permission changes can quit the panel and leave the old server holding the port.
    let leftovers = Process()
    leftovers.executableURL = URL(fileURLWithPath: "/usr/bin/pkill")
    leftovers.arguments = ["-f", serverURL.path]
    try? leftovers.run()
    leftovers.waitUntilExit()
    let server = Process()
    server.executableURL = serverURL
    // Sunucu ekranı arka planda hazırlar ve yakalamadan önce yeniden doğrular.
    var environment = ProcessInfo.processInfo.environment
    if environment["RS_DISPLAY_MODE"] == nil { environment["RS_DISPLAY_MODE"] = "2048x1280" }
    server.environment = environment
    server.currentDirectoryURL = directory
    server.terminationHandler = { process in exit(process.terminationStatus) }
    try server.run()
    let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    signal(SIGTERM, SIG_IGN)
    termination.setEventHandler { if server.isRunning { server.terminate() } }
    termination.resume()
    fputs(
      "Screen Recording: \(CGPreflightScreenCaptureAccess()), Accessibility: \(AXIsProcessTrusted())\n",
      stderr)
    app.run()
  }
}
