class Voice extends AudioWorkletProcessor {
  constructor() {
    super();
    this.phase = 0;
    this.total = 0;
    this.samples = 0;
    this.block = new Int16Array(480);
    this.used = 0;
  }
  process(inputs) {
    for (const x of inputs[0]?.[0] || []) {
      this.total += x;
      this.samples++;
      this.phase += 24000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.block[this.used++] = Math.round(
        Math.max(-1, Math.min(1, this.total / this.samples)) * 32767,
      );
      this.total = this.samples = 0;
      if (this.used === 480) {
        this.port.postMessage(this.block.buffer, [this.block.buffer]);
        this.block = new Int16Array(480);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor("voice", Voice);
