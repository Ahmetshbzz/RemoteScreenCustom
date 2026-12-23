import CoreAudio
import Darwin
import Foundation

// Capture what the Mac plays, except the phone microphone that the receiver
// writes into BlackHole. Sending that microphone back would echo the user.
let frameSamples = 960
let outputRate = 48000.0

func processObject(_ pid: pid_t) -> AudioObjectID? {
  var address = AudioObjectPropertyAddress(
    mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject,
    mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain)
  var pid = pid
  var object = AudioObjectID(kAudioObjectUnknown)
  var size = UInt32(MemoryLayout<AudioObjectID>.size)
  let status = AudioObjectGetPropertyData(
    AudioObjectID(kAudioObjectSystemObject), &address, UInt32(MemoryLayout<pid_t>.size), &pid,
    &size, &object)
  return status == noErr && object != kAudioObjectUnknown ? object : nil
}

func receiverPIDs() -> [pid_t] {
  let bytes = proc_listallpids(nil, 0)
  guard bytes > 0 else { return [] }
  var pids = [pid_t](repeating: 0, count: Int(bytes) / MemoryLayout<pid_t>.size + 16)
  let written = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size))
  guard written > 0 else { return [] }
  var found: [pid_t] = []
  for pid in pids.prefix(Int(written) / MemoryLayout<pid_t>.size) where pid > 0 {
    var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    let length = proc_pidpath(pid, &path, UInt32(path.count))
    guard length > 0 else { continue }
    if String(cString: path).hasSuffix("/receiver") { found.append(pid) }
  }
  return found.sorted()
}

func excludedProcesses() -> [AudioObjectID] {
  var pids = receiverPIDs()
  pids.append(getpid())
  return pids.compactMap(processObject)
}

func defaultOutputUID() -> String? {
  var address = AudioObjectPropertyAddress(
    mSelector: kAudioHardwarePropertyDefaultOutputDevice,
    mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain)
  var device = AudioDeviceID()
  var size = UInt32(MemoryLayout<AudioDeviceID>.size)
  guard
    AudioObjectGetPropertyData(
      AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr
  else { return nil }
  var uidAddress = AudioObjectPropertyAddress(
    mSelector: kAudioDevicePropertyDeviceUID,
    mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain)
  var uid: Unmanaged<CFString>?
  size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  guard AudioObjectGetPropertyData(device, &uidAddress, 0, nil, &size, &uid) == noErr, let uid
  else { return nil }
  return uid.takeRetainedValue() as String
}

final class Ring: @unchecked Sendable {
  private let lock = NSLock()
  private var samples: [Float] = []
  func push(_ values: [Float]) {
    lock.lock()
    samples.append(contentsOf: values)
    if samples.count > Int(outputRate) * 2 {
      samples.removeFirst(samples.count - Int(outputRate))
    }
    lock.unlock()
  }
  func pop(_ count: Int) -> [Float]? {
    lock.lock()
    defer { lock.unlock() }
    guard samples.count >= count else { return nil }
    let out = Array(samples.prefix(count))
    samples.removeFirst(count)
    return out
  }
}

final class Capture {
  var tap = AudioObjectID(kAudioObjectUnknown)
  var aggregate = AudioObjectID(kAudioObjectUnknown)
  var proc: AudioDeviceIOProcID?
  var excluded: [AudioObjectID] = []
  let ring = Ring()
  let queue = DispatchQueue(label: "speaker-tap")

  func start(excluding: [AudioObjectID]) throws {
    stop()
    excluded = excluding.sorted()
    let description = CATapDescription(stereoGlobalTapButExcludeProcesses: excluded)
    description.uuid = UUID()
    description.name = "Remote Screen speaker"
    description.isPrivate = true
    description.muteBehavior = .unmuted
    guard AudioHardwareCreateProcessTap(description, &tap) == noErr else {
      throw NSError(domain: "speaker", code: 2)
    }
    guard let outputUID = defaultOutputUID() else { throw NSError(domain: "speaker", code: 3) }
    let spec: [String: Any] = [
      kAudioAggregateDeviceNameKey: "Remote Screen speaker",
      kAudioAggregateDeviceUIDKey: UUID().uuidString,
      kAudioAggregateDeviceMainSubDeviceKey: outputUID,
      kAudioAggregateDeviceIsPrivateKey: true,
      kAudioAggregateDeviceIsStackedKey: false,
      kAudioAggregateDeviceTapAutoStartKey: true,
      kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
      kAudioAggregateDeviceTapListKey: [[
        kAudioSubTapDriftCompensationKey: true,
        kAudioSubTapUIDKey: description.uuid.uuidString,
      ]],
    ]
    guard AudioHardwareCreateAggregateDevice(spec as CFDictionary, &aggregate) == noErr else {
      throw NSError(domain: "speaker", code: 4)
    }
    let ring = self.ring
    let status = AudioDeviceCreateIOProcIDWithBlock(&proc, aggregate, queue) { _, input, _, _, _ in
      let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
      var mono: [Float] = []
      if buffers.count == 1, let data = buffers[0].mData {
        let channels = max(1, Int(buffers[0].mNumberChannels))
        let count = Int(buffers[0].mDataByteSize) / MemoryLayout<Float>.size
        let samples = data.assumingMemoryBound(to: Float.self)
        mono.reserveCapacity(count / channels)
        var i = 0
        while i + channels <= count {
          var sum: Float = 0
          for c in 0..<channels { sum += samples[i + c] }
          mono.append(sum / Float(channels))
          i += channels
        }
      } else if buffers.count >= 2 {
        let frames = Int(buffers[0].mDataByteSize) / MemoryLayout<Float>.size
        guard let left = buffers[0].mData?.assumingMemoryBound(to: Float.self),
          let right = buffers[1].mData?.assumingMemoryBound(to: Float.self)
        else { return }
        mono.reserveCapacity(frames)
        for i in 0..<frames { mono.append((left[i] + right[i]) * 0.5) }
      }
      if !mono.isEmpty { ring.push(mono) }
    }
    guard status == noErr, AudioDeviceStart(aggregate, proc) == noErr else {
      throw NSError(domain: "speaker", code: 5)
    }
  }

  func stop() {
    if aggregate != kAudioObjectUnknown {
      AudioDeviceStop(aggregate, proc)
      if let proc { AudioDeviceDestroyIOProcID(aggregate, proc) }
      AudioHardwareDestroyAggregateDevice(aggregate)
    }
    if tap != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap) }
    proc = nil
    aggregate = kAudioObjectUnknown
    tap = kAudioObjectUnknown
  }
}

signal(SIGPIPE, SIG_IGN)
let capture = Capture()
do {
  try capture.start(excluding: excludedProcesses())
} catch {
  exit(2)
}
FileHandle.standardOutput.write(Data([1]))
var lastExcluded = excludedProcesses().sorted()
var nextCheck = Date().addingTimeInterval(1)
while true {
  if Date() >= nextCheck {
    let next = excludedProcesses().sorted()
    if next != lastExcluded {
      try? capture.start(excluding: next)
      lastExcluded = next
    }
    nextCheck = Date().addingTimeInterval(1)
  }
  guard let frame = capture.ring.pop(frameSamples) else {
    Thread.sleep(forTimeInterval: 0.005)
    continue
  }
  var pcm = Data(count: frameSamples * 2)
  pcm.withUnsafeMutableBytes { raw in
    let dst = raw.bindMemory(to: Int16.self)
    for i in 0..<frameSamples {
      let clipped = max(-1, min(1, frame[i]))
      dst[i] = Int16(clipped * 32767).littleEndian
    }
  }
  FileHandle.standardOutput.write(pcm)
}
