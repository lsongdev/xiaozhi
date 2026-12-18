// Fractional box resampler. Keeps frame boundaries independent of worklet block size.
export class Framer {
  constructor(inputRate, outputRate, size, emit) {
    this.ratio = inputRate / outputRate;
    this.remaining = this.ratio;
    this.sum = 0;
    this.index = 0;
    this.size = size;
    this.frame = new Float32Array(size);
    this.emit = emit;
  }

  feed(input) {
    for (const sample of input) {
      let weight = 1;
      while (weight > 1e-9) {
        const take = Math.min(weight, this.remaining);
        this.sum += sample * take;
        this.remaining -= take;
        weight -= take;
        if (this.remaining <= 1e-9) {
          this.frame[this.index++] = this.sum / this.ratio;
          this.remaining = this.ratio;
          this.sum = 0;
          if (this.index === this.size) {
            this.emit(this.frame);
            this.frame = new Float32Array(this.size);
            this.index = 0;
          }
        }
      }
    }
  }
}

if (typeof AudioWorkletProcessor !== 'undefined') {
  class Capture extends AudioWorkletProcessor {
    constructor() {
      super();
      this.active = false;
      this.port.onmessage = ({data}) => {
        this.active = data === true;
        if (this.active) this.framer = new Framer(sampleRate, 16000, 960, frame => {
          this.port.postMessage(frame, [frame.buffer]);
        });
      };
    }
    process(inputs) {
      const input = inputs[0]?.[0];
      if (this.active && input) this.framer.feed(input);
      return true;
    }
  }
  registerProcessor('xiaozhi-capture', Capture);
}
