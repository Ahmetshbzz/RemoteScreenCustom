class Listen extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.samples = 0;
    this.offset = 0;
    this.started = false;
    this.port.onmessage = ({ data }) => {
      const input = new Int16Array(data);
      const block = new Float32Array(input.length);
      for (let i = 0; i < input.length; i++) block[i] = input[i] / 32768;
      this.queue.push(block);
      this.samples += block.length;
      // Drop only if playback falls far behind, and keep a short cushion.
      while (this.samples > 48000 * 0.35 && this.queue.length > 2) {
        this.samples -= this.queue.shift().length;
        this.offset = 0;
      }
    };
  }
  process(_, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;
    if (!this.started) {
      if (this.samples < 48000 * 0.06) {
        out.fill(0);
        return true;
      }
      this.started = true;
    }
    const step = 48000 / sampleRate;
    for (let i = 0; i < out.length; i++) {
      if (!this.queue.length) {
        out[i] = 0;
        this.started = false;
        continue;
      }
      const block = this.queue[0];
      const index = this.offset | 0;
      const frac = this.offset - index;
      const a = block[Math.min(index, block.length - 1)];
      const next =
        index + 1 < block.length
          ? block[index + 1]
          : (this.queue[1]?.[0] ?? a);
      out[i] = a + (next - a) * frac;
      this.offset += step;
      while (this.queue.length && this.offset >= this.queue[0].length) {
        this.offset -= this.queue[0].length;
        this.samples -= this.queue.shift().length;
      }
    }
    return true;
  }
}
registerProcessor("listen", Listen);
