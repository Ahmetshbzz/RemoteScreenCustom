class Listen extends AudioWorkletProcessor {
  declare queue: Float32Array[];
  declare samples: number;
  declare offset: number;
  declare started: boolean;
  declare quiet: number | null;
  constructor() {
    super();
    this.queue = [];
    this.samples = 0;
    this.offset = 0;
    this.started = false;
    this.quiet = null;
    this.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (typeof data==="object" && data!==null && "quiet" in data && typeof data.quiet==="number" && Number.isSafeInteger(data.quiet)) {
        this.quiet = data.quiet;
        return;
      }
      if (typeof data==="object" && data!==null && "wake" in data && typeof data.wake==="number" && Number.isSafeInteger(data.wake)) {
        this.quiet = null;
        return;
      }
      if (!(data instanceof ArrayBuffer)) return;
      const input = new Int16Array(data);
      const block = new Float32Array(input.length);
      for (let i = 0; i < input.length; i++) block[i] = (input[i]??0) / 32768;
      this.queue.push(block);
      this.samples += block.length;
      // Drop only if playback falls far behind, and keep a short cushion.
      while (this.samples > 48000 * 0.35 && this.queue.length > 2) {
        this.samples -= (this.queue.shift()?.length ?? 0);
        this.offset = 0;
      }
    };
  }
  process(_: Float32Array[][], outputs: Float32Array[][]) {
    const out = outputs[0]?.[0];
    if (!out) return true;
    if (!this.started) {
      if (this.quiet === null && this.samples < 48000 * 0.06) {
        out.fill(0);
        return true;
      }
      this.started = true;
    }
    const step = 48000 / sampleRate;
    for (let i = 0; i < out.length; i++) {
      if (!this.queue.length) {
        out.fill(0, i);
        this.started = false;
        this.offset = 0;
        break;
      }
      const block = this.queue[0];
      if (!block) break;
      const index = this.offset | 0;
      const frac = this.offset - index;
      const a = block[Math.min(index, block.length - 1)] ?? 0;
      const next =
        index + 1 < block.length
          ? (block[index + 1] ?? a)
          : (this.queue[1]?.[0] ?? a);
      out[i] = a + (next - a) * frac;
      this.offset += step;
      while (this.queue[0] && this.offset >= this.queue[0].length) {
        this.offset -= this.queue[0].length;
        this.samples -= (this.queue.shift()?.length ?? 0);
      }
    }
    if (this.quiet !== null && !this.queue.length) {
      this.port.postMessage({drained: this.quiet});
      this.quiet = null;
      this.started = false;
      this.offset = 0;
    }
    return true;
  }
}
registerProcessor("listen", Listen);
