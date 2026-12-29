export const DEFAULT_DSP = Object.freeze({
  sampleRate: 8000,
  fftSize: 1024,
  hopSize: 512,
  bands: 20,
  minHz: 60,
  maxHz: 3800
});

function createBands(config) {
  const bins = [];
  const nyquistBin = config.fftSize / 2;
  const edges = Array.from({ length: config.bands + 2 }, (_, index) =>
    config.minHz * Math.pow(config.maxHz / config.minHz, index / (config.bands + 1))
  );

  for (let band = 0; band < config.bands; band += 1) {
    const left = edges[band];
    const center = edges[band + 1];
    const right = edges[band + 2];
    const weights = new Map();
    const firstBin = Math.max(1, Math.floor((left * config.fftSize) / config.sampleRate));
    const lastBin = Math.min(nyquistBin, Math.ceil((right * config.fftSize) / config.sampleRate));

    for (let bin = firstBin; bin <= lastBin; bin += 1) {
      const hz = (bin * config.sampleRate) / config.fftSize;
      let weight = 0;
      if (hz >= left && hz <= center) weight = (hz - left) / (center - left);
      if (hz > center && hz <= right) weight = (right - hz) / (right - center);
      if (weight > 0) weights.set(bin, weight);
    }

    if (weights.size === 0) {
      const bin = Math.max(1, Math.min(nyquistBin, Math.round((center * config.fftSize) / config.sampleRate)));
      weights.set(bin, 1);
    }
    bins.push([...weights.entries()]);
  }
  return bins;
}

export class FeatureExtractor {
  constructor(options = {}) {
    this.config = { ...DEFAULT_DSP, ...options };
    const { fftSize, hopSize } = this.config;
    if ((fftSize & (fftSize - 1)) !== 0) throw new Error("fftSize must be a power of two");

    this.ring = new Float32Array(fftSize);
    this.window = new Float32Array(fftSize);
    this.real = new Float32Array(fftSize);
    this.imag = new Float32Array(fftSize);
    this.bandBins = createBands(this.config);
    this.writeIndex = 0;
    this.totalSamples = 0;
    this.frameIndex = 0;
    for (let index = 0; index < fftSize; index += 1) {
      this.window[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / fftSize);
    }
  }

  push(samples) {
    const frames = [];
    const { fftSize, hopSize } = this.config;
    for (let index = 0; index < samples.length; index += 1) {
      this.ring[this.writeIndex] = samples[index];
      this.writeIndex = (this.writeIndex + 1) % fftSize;
      this.totalSamples += 1;
      if (this.totalSamples >= fftSize && (this.totalSamples - fftSize) % hopSize === 0) {
        frames.push(this.extractFrame());
      }
    }
    return frames;
  }

  extractFrame() {
    const { fftSize, sampleRate } = this.config;
    let squareSum = 0;
    for (let index = 0; index < fftSize; index += 1) {
      const sample = this.ring[(this.writeIndex + index) % fftSize];
      this.real[index] = sample * this.window[index];
      this.imag[index] = 0;
      squareSum += sample * sample;
    }
    this.fft(this.real, this.imag);

    const power = new Float32Array(fftSize / 2 + 1);
    for (let bin = 0; bin < power.length; bin += 1) {
      power[bin] = (this.real[bin] ** 2 + this.imag[bin] ** 2) / (fftSize * fftSize);
    }

    const vector = this.bandBins.map((entries) => {
      let weightedPower = 0;
      let totalWeight = 0;
      for (const [bin, weight] of entries) {
        weightedPower += power[bin] * weight;
        totalWeight += weight;
      }
      return Math.log(weightedPower / totalWeight + 1e-10);
    });

    const frame = {
      index: this.frameIndex,
      endTime: this.totalSamples / sampleRate,
      rms: Math.sqrt(squareSum / fftSize),
      vector
    };
    this.frameIndex += 1;
    return frame;
  }

  fft(real, imag) {
    const size = real.length;
    for (let index = 1, reversed = 0; index < size; index += 1) {
      let bit = size >> 1;
      for (; reversed & bit; bit >>= 1) reversed ^= bit;
      reversed ^= bit;
      if (index < reversed) {
        [real[index], real[reversed]] = [real[reversed], real[index]];
        [imag[index], imag[reversed]] = [imag[reversed], imag[index]];
      }
    }

    for (let length = 2; length <= size; length <<= 1) {
      const angle = (-2 * Math.PI) / length;
      const stepReal = Math.cos(angle);
      const stepImag = Math.sin(angle);
      for (let start = 0; start < size; start += length) {
        let twiddleReal = 1;
        let twiddleImag = 0;
        for (let offset = 0; offset < length / 2; offset += 1) {
          const even = start + offset;
          const odd = even + length / 2;
          const oddReal = real[odd] * twiddleReal - imag[odd] * twiddleImag;
          const oddImag = real[odd] * twiddleImag + imag[odd] * twiddleReal;
          real[odd] = real[even] - oddReal;
          imag[odd] = imag[even] - oddImag;
          real[even] += oddReal;
          imag[even] += oddImag;
          const nextReal = twiddleReal * stepReal - twiddleImag * stepImag;
          twiddleImag = twiddleReal * stepImag + twiddleImag * stepReal;
          twiddleReal = nextReal;
        }
      }
    }
  }
}
