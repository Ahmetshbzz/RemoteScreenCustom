import CoreAudio
import Foundation

// Query input activity, never open an audio device or read microphone samples.
@available(macOS 14.2, *)
enum Dictation {
  private static func property(_ key: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
      mSelector: key, mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain)
  }
  static func active() -> [AudioObjectID: Bool]? {
    let system = AudioObjectID(kAudioObjectSystemObject)
    var list = property(kAudioHardwarePropertyProcessObjectList)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(system, &list, 0, nil, &size) == noErr else { return nil }
    if size == 0 { return [:] }
    var ids = [AudioObjectID](repeating: 0, count: Int(size) / 4)
    guard AudioObjectGetPropertyData(system, &list, 0, nil, &size, &ids) == noErr else {
      return nil
    }
    var clients: [AudioObjectID: Bool] = [:]
    for id in ids {
      var input = property(kAudioProcessPropertyIsRunningInput)
      var running: UInt32 = 0
      size = 4
      guard AudioObjectGetPropertyData(id, &input, 0, nil, &size, &running) == noErr, running != 0
      else { continue }
      clients[id] = false
      var bundle = property(kAudioProcessPropertyBundleID)
      var name: Unmanaged<CFString>?
      size = UInt32(MemoryLayout.size(ofValue: name))
      guard AudioObjectGetPropertyData(id, &bundle, 0, nil, &size, &name) == noErr, let name else {
        continue
      }
      let value = (name.takeRetainedValue() as String).lowercased()
      if ["com.openai.chat", "com.openai.chatgpt", "com.openai.codex"].contains(where: {
        value == $0 || value.hasPrefix($0 + ".")
      }) {
        clients[id] = true
      }
    }
    return clients
  }
  static func watch() -> Task<Void, Never> {
    Task.detached(priority: .utility) {
      var last: [AudioObjectID: Bool] = [:]
      var first = true
      var monitored: AudioObjectID?
      while !Task.isCancelled {
        if let clients = active() {
          // Keep process identifiers private. Only emit start/stop and whether
          // the process is a recognized dictation client.
          if let ended = monitored, clients[ended] == nil {
            monitored = nil
            reportEvent(["dictation": false])
          }
          let added = clients.filter { last[$0.key] == nil }
          if let next = added.first(where: { $0.value }) ?? added.first {
            monitored = next.key
            reportEvent(["dictation": true, "initial": first, "known": next.value])
          }
          first = false
          last = clients
        }
        do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
      }
    }
  }
}
