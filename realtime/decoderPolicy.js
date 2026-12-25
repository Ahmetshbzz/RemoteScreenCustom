// Prefer hardware when supported, never require it. A preference is not
// evidence of the actual decoder implementation.
export class DecoderPolicy {
  rejected=new Set();
  prefersHardware(codec){return !this.rejected.has(codec);}
  configure(decoder,codec) {
    const base={codec,optimizeForLatency:true};
    if(this.prefersHardware(codec)){
      try {
        decoder.configure({...base,hardwareAcceleration:"prefer-hardware"});
        return true;
      } catch {
        this.rejected.add(codec);
      }
    }
    decoder.configure(base);
    return false;
  }
  retryWithoutHardware(codec) {
    if(!codec||!this.prefersHardware(codec))return false;
    this.rejected.add(codec);
    return true;
  }
}
