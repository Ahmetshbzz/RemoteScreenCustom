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

let expectedReceiverPath: String? = {
  var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
  let length = proc_pidpath(getpid(), &path, UInt32(path.count))
  guard length > 0 else { return nil }
  return URL(fileURLWithPath: String(cString: path))
    .deletingLastPathComponent()
    .appendingPathComponent("receiver")
    .path
}()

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
    let procPath = String(cString: path)
    if let expected = expectedReceiverPath {
      if procPath == expected { found.append(pid) }
    } else if procPath.hasSuffix("/receiver") {
      found.append(pid)
    }
  }
  return found.sorted()
}

func excludedProcesses() -> (objects: [AudioObjectID], ready: Bool) {
  let receivers = receiverPIDs()
  var objects: [AudioObjectID] = []
  var ready = true
  for pid in receivers {
    // The receiver is not an audio process until its engine starts. Capturing
    // before that object exists would send the phone microphone back.
    if let object = processObject(pid) { objects.append(object) }
    else { ready = false }
  }
  if let object = processObject(getpid()) { objects.append(object) }
  return (objects.sorted(), ready)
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
      // The aggregate lists the output device's own inputs first. The tap is last.
      // Each tap buffer is interleaved stereo, not one channel per buffer.
      guard buffers.count > 0 else { return }
      let buffer = buffers[buffers.count - 1]
      guard let data = buffer.mData else { return }
      let channels = max(1, Int(buffer.mNumberChannels))
      let count = Int(buffer.mDataByteSize) / MemoryLayout<Float>.size
      let samples = data.assumingMemoryBound(to: Float.self)
      var mono: [Float] = []
      mono.reserveCapacity(count / channels)
      var i = 0
      while i + channels <= count {
        var sum: Float = 0
        for c in 0..<channels { sum += samples[i + c] }
        mono.append(sum / Float(channels))
        i += channels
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
  try capture.start(excluding: excludedProcesses().objects)
} catch {
  exit(2)
}
FileHandle.standardOutput.write(Data([1]))
var lastExcluded = excludedProcesses()
var nextCheck = Date().addingTimeInterval(0.1)
while true {
  if Date() >= nextCheck {
    let next = excludedProcesses()
    if next.objects != lastExcluded.objects {
      try? capture.start(excluding: next.objects)
    }
    lastExcluded = next
    nextCheck = Date().addingTimeInterval(0.1)
  }
  guard let frame = capture.ring.pop(frameSamples) else {
    Thread.sleep(forTimeInterval: 0.005)
    continue
  }
  var pcm = Data(count: frameSamples * 2)
  // Keep the phone stream clocked, but send silence until the receiver is excluded.
  if lastExcluded.ready {
    pcm.withUnsafeMutableBytes { raw in
      let dst = raw.bindMemory(to: Int16.self)
      for i in 0..<frameSamples {
        let clipped = max(-1, min(1, frame[i]))
        dst[i] = Int16(clipped * 32767).littleEndian
      }
    }
  }
  FileHandle.standardOutput.write(pcm)
}
