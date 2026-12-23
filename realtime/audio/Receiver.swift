import AVFoundation
import CoreAudio

// Only write to the virtual cable. Never switch the default output or open
// a Mac recording device. The sender provides little-endian mono PCM at 24 kHz.
func cable() -> AudioDeviceID? {
  var key = AudioObjectPropertyAddress(
    mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain)
  var size: UInt32 = 0
  let system = AudioObjectID(kAudioObjectSystemObject)
  guard AudioObjectGetPropertyDataSize(system, &key, 0, nil, &size) == 0 else { return nil }
  var devices = [AudioDeviceID](repeating: 0, count: Int(size) / 4)
  guard AudioObjectGetPropertyData(system, &key, 0, nil, &size, &devices) == 0 else { return nil }
  key.mSelector = kAudioObjectPropertyName
  for device in devices {
    var name: Unmanaged<CFString>?
    size = UInt32(MemoryLayout.size(ofValue: name))
    if AudioObjectGetPropertyData(device, &key, 0, nil, &size, &name) == 0,
      let name, name.takeRetainedValue() as String == "BlackHole 2ch"
    {
      return device
    }
  }
  return nil
}
guard var device = cable() else { exit(2) }
let engine = AVAudioEngine()
let player = AVAudioPlayerNode()
guard let unit = engine.outputNode.audioUnit,
  AudioUnitSetProperty(
    unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &device, 4) == 0,
  let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)
else { exit(3) }
engine.attach(player)
engine.connect(player, to: engine.mainMixerNode, format: format)
try engine.start()
player.play()
FileHandle.standardOutput.write(Data([1]))
let slots = DispatchSemaphore(value: 5)
let input = FileHandle.standardInput
while true {
  var data = Data()
  while data.count < 960 {
    let part = input.readData(ofLength: 960 - data.count)
    if part.isEmpty { exit(0) }
    data.append(part)
  }
  guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 480),
    let dst = buffer.floatChannelData?[0], slots.wait(timeout: .now()) == .success
  else { continue }
  buffer.frameLength = 480
  data.withUnsafeBytes { bytes in
    for i in 0..<480 {
      dst[i] = Float(bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) / 32768
    }
  }
  player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { _ in slots.signal() }
}
