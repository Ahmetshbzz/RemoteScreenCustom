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
    // Recheck from the actual GUI process, without requesting new grants.
    // A notification carries no commands or user data. Bound repeated probes.
    let pid = ProcessInfo.processInfo.processIdentifier
    func reportPermissions() {
      let screen = CGPreflightScreenCaptureAccess()
      let access = AXIsProcessTrusted()
      fputs("[permissions] pid=\(pid) screen=\(screen) access=\(access)\n", stderr)
    }
    var token: Int32 = 0
    var lastProbe = -Double.infinity
    let name = "local.remotescreencustom.permissions.\(pid)"
    let registered = notify_register_dispatch(name, &token, .main) { _ in
      let time = ProcessInfo.processInfo.systemUptime
      guard time - lastProbe >= 0.25 else { return }
      lastProbe = time
      reportPermissions()
    } == NOTIFY_STATUS_OK
    defer { if registered { notify_cancel(token) } }
    reportPermissions()
    app.run()
  }
}
