// Otomatik kalite: gecikmenin kendisi değil, artışı, kayıp ve biriken
// görüntüler tıkanıklığı gösterir. Durağan 4 Hz akış düşük sunum FPS'i
// yüzünden cezalandırılmaz. Tüm kararlar yeni ölçümlere dayanır.
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
export interface QualitySample { zoomed?: boolean; fresh: boolean; rtt?: number | undefined; queueMs?: number | undefined; jitterMs?: number | undefined; sourceFps?: number | undefined; lost?: number | undefined; lossRatio?: number | undefined; drops?: number | undefined; fps?: number | undefined; idle?: boolean | undefined; }
export const nominalMbps = [2,3.5,5.5,7,9.5,18];
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export class RelativeDelay {
  floor: number | undefined = undefined;
  last: number | undefined = undefined;
  reset() { this.floor=this.last=undefined; }
  observe(arrivalMs: number | undefined, sourceMs: number | undefined) {
    if (!finite(arrivalMs) || !finite(sourceMs)) return undefined;
    const offset=arrivalMs-sourceMs;
    // The host and phone clocks do not need to be synchronized. Track only
    // extra delay above the best arrival offset in this transport generation.
    if (this.floor===undefined || offset<this.floor) this.floor=offset;
    else if(this.last!==undefined && offset-this.floor<40) {
      // Allow only slow drift between unsynchronized clocks; never absorb
      // hundreds of milliseconds of queued media as a new baseline.
      this.floor+=Math.min(offset-this.floor,Math.max(0,arrivalMs-this.last)*.001);
    }
    this.last=arrivalMs;
    return Math.max(0,offset-this.floor);
  }
}
export class AdaptiveQuality {
  budget=100;
  level=5;
  bad=0;
  good=0;
  holdUntil=0;
  rttFloor: number | undefined=undefined;
  plateau: number | undefined=undefined;
  rising=false;
  stableHigh=0;
  resetEvidence() { this.rising=false;this.bad=this.good=this.stableHigh=0; this.rttFloor=this.plateau=undefined; }
  manual(level: number,now: number) {
    this.level=clamp(level,0,5);this.budget=100;
    this.resetEvidence();this.holdUntil=now+3000;
    return {level:this.level,budget:this.budget};
  }
  changeBudget(value: number,now: number) {
    this.budget=clamp(value,45,100);
    this.good=0;
    // Let bitrate changes take effect before another decision.
    this.holdUntil=now+1000;
    return {budget:this.budget};
  }
  changeLevel(next: number,now: number) {
    const oldRate=(nominalMbps[this.level] ?? 2)*this.budget/100;
    const previous=this.level;
    this.level=clamp(next,0,5);
    // Keep an upward/downward resolution step from abruptly increasing
    // the configured bitrate. Actual measured traffic remains content-dependent.
    const desired=clamp(Math.floor(oldRate/(nominalMbps[this.level] ?? 2)*100),45,100);
    this.budget=this.level<previous?Math.min(70,desired):desired;
    this.bad=this.good=0;
    this.holdUntil=now+4000;
    return {level:this.level,budget:this.budget};
  }
  observe(s: QualitySample,now: number) {
    if (!s.fresh || !finite(now)) return null;
    const rtt=finite(s.rtt) && s.rtt>=0?s.rtt:undefined;
    if(rtt!==undefined && (this.rttFloor===undefined || rtt<this.rttFloor))this.rttFloor=rtt;
    let delayGrowth=rtt!==undefined && this.rttFloor!==undefined &&
      rtt-this.rttFloor>Math.max(80,this.rttFloor*.6);
    const queue=finite(s.queueMs)&&s.queueMs>180;
    // A jitter buffer holds frames on their source cadence. 250 ms of
    // dwell can be normal for a 4 Hz stream, unlike sustained motion.
    const jitterLimit=finite(s.sourceFps)&&s.sourceFps>0
      ? Math.max(180,1400/s.sourceFps):180;
    const jitter=finite(s.jitterMs)&&s.jitterMs>jitterLimit;
    // During motion, cut bitrate earlier when delay builds and the phone
    // is already missing frames. Never penalize a quiet desktop for low FPS.
    const fallingBehind=s.idle===false && finite(s.sourceFps) && s.sourceFps>=20 &&
      finite(s.fps) && s.fps<s.sourceFps*.8 && finite(s.jitterMs) && s.jitterMs>95;
    const lossy=(s.lost??0)>=3 && finite(s.lossRatio)&&s.lossRatio>.025;
    const drops=(s.drops??0)>=4;
    // A changed but now stable route (e.g. Wi-Fi to mobile) may have a
    // permanently higher baseline. Relearn it only with no other congestion.
    const clean= !queue&&!jitter&&!fallingBehind&&!lossy&&!drops &&
      finite(s.fps)&&s.fps>0 && finite(s.sourceFps)&&s.sourceFps>0 && s.fps>=s.sourceFps*.85;
    if (delayGrowth && clean && rtt!==undefined) {
      // Compare against the start of the plateau. A gradual queue ramp
      // can look stable when only consecutive samples are compared.
      if (this.plateau===undefined || Math.abs(rtt-this.plateau)>=30) {
        this.rising=this.plateau!==undefined && rtt>this.plateau;
        this.plateau=rtt;
        this.stableHigh=1;
      } else {
        this.stableHigh++;
        if(this.stableHigh>=5) {
          this.rising=false;
          this.rttFloor=rtt;
          this.plateau=undefined;
          this.stableHigh=0;
        }
        delayGrowth=this.rising;
      }
    } else {
      this.plateau=undefined;
      this.rising=false;
      this.stableHigh=0;
    }
    const congested=Boolean(delayGrowth||queue||jitter||fallingBehind||lossy||drops);
    this.bad=congested?Math.min(30,this.bad+1):0;
    // Neither a paused stream nor a stale packet constitutes recovery proof.
    const healthyPresentation=finite(s.fps)&&s.fps>0&&
      (s.idle===true || (finite(s.sourceFps)&&s.sourceFps>0&&s.fps>=Math.max(1,s.sourceFps*.65)));
    this.good=!congested&&healthyPresentation?Math.min(30,this.good+1):0;
    if(now<this.holdUntil)return null;
    if(this.bad>=2&&this.budget>45)return this.changeBudget(this.budget-15,now);
    if(this.bad>=5&&this.level>0)return this.changeLevel(this.level-1,now);
    // While reading, spend recovered bandwidth on resolution first.
    if(s.zoomed && this.good>=3 && this.level<5 && this.budget>=86)
      return this.changeLevel(this.level+1,now);
    const recovery=s.idle===true && !s.zoomed ? 8 : 3;
    if(this.good>=recovery&&this.budget<100)return this.changeBudget(this.budget+10,now);
    if(this.good>=(s.idle===true?12:6)&&this.level<5)return this.changeLevel(this.level+1,now);
    return null;
  }
  sharp(now: number) {
    if (!this.bad && this.good>=3 && this.budget>=86 && this.level<5 && now>=this.holdUntil) return this.changeLevel(this.level+1,now);
    return null;
  }
}
// Cumulative counters may reset on RTC track changes, decoder restarts or
// reconnect. A decrease is not a negative loss rate or a useful sample.
export function positiveDelta(value: number | undefined,previous: number | undefined) {
  return finite(value)&&finite(previous)&&value>=previous?value-previous:undefined;
}
