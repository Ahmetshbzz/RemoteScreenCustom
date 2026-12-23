import AppKit
import Foundation

let app = NSApplication.shared
let home = FileManager.default.homeDirectoryForCurrentUser
let directory = home.appendingPathComponent("Library/Application Support/RemoteScreenCustom")
let server = Process()
server.executableURL = directory.appendingPathComponent("bin/remote-screen")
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
