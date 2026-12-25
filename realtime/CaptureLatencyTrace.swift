#if CAPTURE_LATENCY_TRACE || CADENCE_TEST
// Yalnız açıkça istenen tek ölçüm. Piksel, konum, uygulama ve giriş içeriği yok.
struct CaptureLatencyTrace: Sendable {
  static let limit = 2.0
  let id: Int
  let receivedAt: Double
  let postStartedAt: Double
  var changedGeneration: UInt64?
  var submissionReported = false

  struct Event: Sendable {
    let id: Int
    let stage: String
    let elapsedMs: Double
    var pts: UInt32?
    var sourceMs: Double?
    var writtenMs: Double?
    var callbackMs: Double?
    var workStartMs: Double?
    var motionMs: Double?
    var wire: [String: Any] {
      var event: [String: Any] = ["id": id, "stage": stage, "elapsedMs": elapsedMs]
      if let pts { event["pts"] = pts }
      if let sourceMs { event["sourceMs"] = sourceMs }
      if let writtenMs { event["writtenMs"] = writtenMs }
      if let callbackMs { event["callbackMs"] = callbackMs }
      if let workStartMs { event["workStartMs"] = workStartMs }
      if let motionMs { event["motionMs"] = motionMs }
      return ["latencyTrace": event]
    }
  }
  func duration(_ time: Double) -> Double? {
    let interval = time - receivedAt
    guard interval.isFinite, interval >= 0, interval <= Self.limit else { return nil }
    return interval * 1000
  }
  func event(_ stage: String, at time: Double) -> Event? {
    guard let elapsedMs = duration(time) else { return nil }
    return Event(id: id, stage: stage, elapsedMs: elapsedMs)
  }
  mutating func changed(stamp: Double, observedAt: Double, generation: UInt64,
    callbackAt: Double? = nil, workStartedAt: Double? = nil) -> Event? {
    guard changedGeneration == nil, stamp >= postStartedAt,
      let sourceMs = duration(stamp), var result = event("capture", at: observedAt),
      sourceMs <= result.elapsedMs
    else { return nil }
    changedGeneration = generation
    result.sourceMs = sourceMs
    if let callbackAt, let workStartedAt,
      let callbackMs = duration(callbackAt), let workStartMs = duration(workStartedAt),
      sourceMs <= callbackMs, callbackMs <= workStartMs, workStartMs <= result.elapsedMs {
      result.callbackMs = callbackMs
      result.workStartMs = workStartMs
      result.motionMs = result.elapsedMs - workStartMs
    }
    return result
  }
  func canTrace(generation: UInt64, now: Double) -> Bool {
    guard let changedGeneration else { return false }
    return generation >= changedGeneration && duration(now) != nil
  }
  func encoded(at callback: Double, writtenAt: Double, pts: UInt32) -> Event? {
    guard var result = event("encoded", at: callback),
      let writtenMs = duration(writtenAt), writtenMs >= result.elapsedMs else { return nil }
    result.pts = pts
    result.writtenMs = writtenMs
    return result
  }
  var timeout: Event { Event(id: id, stage: "timeout", elapsedMs: Self.limit * 1000) }
}
#endif
