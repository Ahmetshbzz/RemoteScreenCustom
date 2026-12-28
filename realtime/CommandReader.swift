import Foundation

// One blocking pipe reader, one main-actor consumer. Only wakeups coalesce.
// Commands remain ordered and the pipe provides backpressure after 16 lines.
final class CommandReader: @unchecked Sendable {
  private let slots = DispatchSemaphore(value: 16)
  private let lock = NSLock()
  private var stopped = false
  private var pending: [String] = []
  private let wake = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))

  private func readCommands() {
    defer { wake.continuation.finish() }
    while true {
      slots.wait()
      guard !lock.withLock({ stopped }), let line = readLine() else { return }
      let notify = lock.withLock {
        pending.append(line)
        return pending.count == 1
      }
      if notify, case .terminated = wake.continuation.yield(()) { return }
    }
  }

  @MainActor func consume(_ handle: @MainActor (String) async throws -> Void) async rethrows {
    let queue = DispatchQueue(label: "panel.input", qos: .userInteractive)
    queue.async { self.readCommands() }
    defer {
      lock.withLock { stopped = true }
      wake.continuation.finish()
      slots.signal()
    }
    for await _ in wake.stream {
      // Drain immediately, never wait for additional keys to form a batch.
      let lines = lock.withLock {
        let lines = pending
        pending = []
        return lines
      }
      for line in lines {
        slots.signal()
        try await handle(line)
      }
    }
  }
}
