// H.265 geri dönüşü ve sıradan RTC yeniden denemesi ayrı bütçelerdir.
// Bütçe kısa süreli tek kare sunumuyla değil, sürdürülen RTC akışıyla yenilenir.
export class RtcRetryPolicy {
  hevcBlocked = false;
  retryUsed = false;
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
  failure({ available, attemptedHevc, codec }: {available: boolean; attemptedHevc: boolean; codec?: string | undefined}) {
    this.start();
    if (!available) return "websocket";
    if (attemptedHevc && codec !== "h264" && !this.hevcBlocked) {
      this.hevcBlocked = true;
      return "avc-retry";
    }
    if (!this.retryUsed) {
      this.retryUsed = true;
      return "rtc-retry";
    }
    return "websocket";
  }
}
