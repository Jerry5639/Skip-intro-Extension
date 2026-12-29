class IntroCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 8000;
    this.chunkSize = 512;
    this.chunk = new Float32Array(this.chunkSize);
    this.chunkFill = 0;
    this.phase = 0;

    const cutoff = 3400;
    const q = 0.7071067811865476;
    const omega = (2 * Math.PI * cutoff) / sampleRate;
    const cosine = Math.cos(omega);
    const alpha = Math.sin(omega) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cosine) / 2) / a0;
    this.b1 = (1 - cosine) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cosine) / a0;
    this.a2 = (1 - alpha) / a0;
    this.z1 = 0;
    this.z2 = 0;
  }

  lowPass(sample) {
    const output = this.b0 * sample + this.z1;
    this.z1 = this.b1 * sample - this.a1 * output + this.z2;
    this.z2 = this.b2 * sample - this.a2 * output;
    return output;
  }

  process(inputs, outputs) {
    const input = inputs[0] || [];
    const output = outputs[0] || [];

    // Pass the original captured sound through unchanged so the tab stays audible.
    if (input.length > 0) {
      for (let channel = 0; channel < output.length; channel += 1) {
        output[channel].set(input[Math.min(channel, input.length - 1)]);
      }
    }
    if (input.length === 0 || input[0].length === 0) return true;

    const frameCount = input[0].length;
    const channelCount = input.length;
    for (let index = 0; index < frameCount; index += 1) {
      let mono = 0;
      for (let channel = 0; channel < channelCount; channel += 1) mono += input[channel][index];
      mono /= channelCount;
      const filtered = this.lowPass(mono);
      this.phase += this.targetRate;
      if (this.phase >= sampleRate) {
        this.phase -= sampleRate;
        this.chunk[this.chunkFill] = filtered;
        this.chunkFill += 1;
        if (this.chunkFill === this.chunkSize) {
          this.port.postMessage({ type: "pcm", samples: this.chunk.buffer }, [this.chunk.buffer]);
          this.chunk = new Float32Array(this.chunkSize);
          this.chunkFill = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("intro-capture", IntroCaptureProcessor);
