// Prefer hardware when supported, never require it. A preference is not
// evidence of the actual decoder implementation.
export class DecoderPolicy {
  rejected=new Set<string>();
  prefersHardware(codec: string){return !this.rejected.has(codec);}
  configure(decoder: Pick<VideoDecoder, "configure">,codec: string) {
    const base: VideoDecoderConfig={codec,optimizeForLatency:true};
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
  retryWithoutHardware(codec: string | undefined) {
    if(!codec||!this.prefersHardware(codec))return false;
    this.rejected.add(codec);
    return true;
  }
}
