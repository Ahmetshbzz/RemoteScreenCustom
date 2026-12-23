import CoreAudio
import Foundation

func devices() -> [AudioDeviceID] {
  var key = AudioObjectPropertyAddress(
    mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain)
  var size: UInt32 = 0
  let system = AudioObjectID(kAudioObjectSystemObject)
  guard AudioObjectGetPropertyDataSize(system, &key, 0, nil, &size) == 0 else { return [] }
  var list = [AudioDeviceID](repeating: 0, count: Int(size) / 4)
  guard AudioObjectGetPropertyData(system, &key, 0, nil, &size, &list) == 0 else { return [] }
  return list
}

func name(of device: AudioDeviceID) -> String {
  var key = AudioObjectPropertyAddress(
    mSelector: kAudioObjectPropertyName, mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain)
  var value: Unmanaged<CFString>?
  var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  guard AudioObjectGetPropertyData(device, &key, 0, nil, &size, &value) == 0, let value else {
    return ""
  }
  return value.takeRetainedValue() as String
}

func setDefault(_ device: AudioDeviceID, selector: AudioObjectPropertySelector) -> Bool {
  var key = AudioObjectPropertyAddress(
    mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain)
  var id = device
  let size = UInt32(MemoryLayout<AudioDeviceID>.size)
  return AudioObjectSetPropertyData(
    AudioObjectID(kAudioObjectSystemObject), &key, 0, nil, size, &id) == 0
}

guard let cable = devices().first(where: { name(of: $0) == "BlackHole 2ch" }) else {
  fputs("BlackHole 2ch is not installed\n", stderr)
  exit(2)
}
let input = setDefault(cable, selector: kAudioHardwarePropertyDefaultInputDevice)
let output = setDefault(cable, selector: kAudioHardwarePropertyDefaultOutputDevice)
let system = setDefault(cable, selector: kAudioHardwarePropertyDefaultSystemOutputDevice)
guard input && output && system else {
  fputs("Could not make BlackHole 2ch the default audio device\n", stderr)
  exit(3)
}
print("BlackHole 2ch is the default input and output")
