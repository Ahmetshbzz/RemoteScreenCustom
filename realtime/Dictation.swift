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
  static func active() -> Bool? {
    let system = AudioObjectID(kAudioObjectSystemObject)
    var list = property(kAudioHardwarePropertyProcessObjectList)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(system, &list, 0, nil, &size) == noErr else { return nil }
    if size == 0 { return false }
    var ids = [AudioObjectID](repeating: 0, count: Int(size) / 4)
    guard AudioObjectGetPropertyData(system, &list, 0, nil, &size, &ids) == noErr else {
      return nil
    }
    for id in ids {
      var input = property(kAudioProcessPropertyIsRunningInput)
      var running: UInt32 = 0
      size = 4
      guard AudioObjectGetPropertyData(id, &input, 0, nil, &size, &running) == noErr, running != 0
      else { continue }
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
        return true
      }
    }
    return false
  }
  static func watch() -> Task<Void, Never> {
    Task.detached(priority: .utility) {
      var last: Bool?
      while !Task.isCancelled {
        if let active = active(), last != active {
          reportEvent(["dictation": active, "initial": last == nil])
          last = active
        }
        do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
      }
    }
  }
}
