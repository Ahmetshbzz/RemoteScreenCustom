class Listen extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.port.onmessage = ({ data }) => {
      if (this.queue.length > 12) this.queue.shift();
      this.queue.push(new Int16Array(data));
    };
  }
  process(_, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;
    const step = 48000 / sampleRate;
    for (let i = 0; i < out.length; i++) {
      if (!this.queue.length) {
        out[i] = 0;
        continue;
      }
      const block = this.queue[0];
      const index = Math.min(block.length - 1, this.offset | 0);
      out[i] = block[index] / 32768;
      this.offset += step;
      if (this.offset >= block.length) {
        this.offset -= block.length;
        this.queue.shift();
      }
    }
    return true;
  }
}
registerProcessor("listen", Listen);
