// H.265 geri dönüşü ve sıradan RTC yeniden denemesi ayrı bütçelerdir.
// Bütçe kısa süreli tek kare sunumuyla değil, sürdürülen RTC akışıyla yenilenir.
export class RtcRetryPolicy {
  hevcBlocked = false;
  retryUsed = false;
  private retryRelayOnly = false;
  healthySince: number | undefined = undefined;
  lastFrame: number | undefined = undefined;
  start() {
    this.healthySince = this.lastFrame = undefined;
  }
  present(now: number) {
    if (!Number.isFinite(now)) return;
    if (this.lastFrame === undefined || now < this.lastFrame || now - this.lastFrame > 2500)
      this.healthySince = now;
    this.lastFrame = now;
    if (this.healthySince!==undefined && now - this.healthySince >= 45000) this.retryUsed = false;
  }
  // A failed relay-only attempt must not pin subsequent attempts to TURN.
  retryDirect() {
    this.retryUsed = false;
  }
  transport(servers: RTCIceServer[], rtcOnly: boolean): RTCIceTransportPolicy {
    const hasTurn = servers.some(s => [s.urls].flat().some(url => /^turns?:/.test(url)));
    return rtcOnly && this.retryUsed && this.retryRelayOnly && hasTurn ? "relay" : "all";
  }
  failure({ available, attemptedHevc, codec, presented }: {available: boolean; attemptedHevc: boolean; presented?:boolean; codec?: string | undefined}) {
    this.start();
    if (!available) return "websocket";
    if (!presented && attemptedHevc && codec !== "h264" && !this.hevcBlocked) {
      this.hevcBlocked = true;
      return "avc-retry";
    }
    if (!this.retryUsed) {
      // A live path that later failed may have been a relay itself.
      // After handoff, let direct UDP and both Anycast endpoints compete.
      // Reserve relay-only for a failed initial ICE/decoder startup.
      this.retryRelayOnly = !presented;
      this.retryUsed = true;
      return "rtc-retry";
    }
    return "websocket";
  }
}
