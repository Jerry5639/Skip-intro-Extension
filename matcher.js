export class IntroMatcher {
  constructor(template) {
    this.template = template;
    this.frames = [];
    this.rmsValues = [];
    this.addedFrames = 0;
    this.lastCandidate = null;
    this.confirmations = 0;

    this.queryFrames = template.queryFrames ?? 64;
    this.matchEvery = template.matchEvery ?? 8;
    this.threshold = template.threshold ?? 0.72;
    this.minMargin = template.minMargin ?? 0.02;
    this.minRms = template.minRms ?? 0.00015;
    this.bands = template.bands;
    this.reference = Float32Array.from(template.features);
    this.referenceFrames = template.frameCount;
    this.candidateCount = this.referenceFrames - this.queryFrames + 1;
    if (this.candidateCount < 1) throw new Error("Reference audio is shorter than the query window");

    this.referenceMeans = new Float32Array(this.candidateCount * this.bands);
    this.referenceNorms = new Float32Array(this.candidateCount * this.bands);
    this.prepareReferenceWindows();
  }

  prepareReferenceWindows() {
    const { bands, referenceFrames, candidateCount, queryFrames } = this;
    for (let band = 0; band < bands; band += 1) {
      const sums = new Float64Array(referenceFrames + 1);
      const squares = new Float64Array(referenceFrames + 1);
      for (let frame = 0; frame < referenceFrames; frame += 1) {
        const value = this.reference[frame * bands + band];
        sums[frame + 1] = sums[frame] + value;
        squares[frame + 1] = squares[frame] + value * value;
      }
      for (let start = 0; start < candidateCount; start += 1) {
        const end = start + queryFrames;
        const mean = (sums[end] - sums[start]) / queryFrames;
        const norm = Math.sqrt(Math.max(0, squares[end] - squares[start] - queryFrames * mean * mean));
        this.referenceMeans[start * bands + band] = mean;
        this.referenceNorms[start * bands + band] = norm;
      }
    }
  }

  addFrame(frame) {
    this.frames.push(frame.vector);
    this.rmsValues.push(frame.rms);
    this.addedFrames += 1;
    if (this.frames.length > this.queryFrames) {
      this.frames.shift();
      this.rmsValues.shift();
    }
    if (this.frames.length < this.queryFrames || this.addedFrames % this.matchEvery !== 0) return null;

    const meanRms = this.rmsValues.reduce((sum, value) => sum + value, 0) / this.rmsValues.length;
    if (meanRms < this.minRms) {
      this.resetConfirmation();
      return null;
    }

    const candidate = this.findBestCandidate();
    if (!candidate || candidate.score < this.threshold || candidate.margin < this.minMargin) {
      this.resetConfirmation();
      return null;
    }

    if (this.lastCandidate) {
      const elapsed = this.addedFrames - this.lastCandidate.addedAt;
      const expectedStart = this.lastCandidate.start + elapsed;
      this.confirmations = Math.abs(candidate.start - expectedStart) <= 3 ? this.confirmations + 1 : 1;
    } else {
      this.confirmations = 1;
    }
    this.lastCandidate = { ...candidate, addedAt: this.addedFrames };
    if (this.confirmations < 2) return null;

    const matched = {
      ...candidate,
      referenceEnd: this.referenceEnd(candidate.start),
      templateDuration: this.template.duration
    };
    this.resetConfirmation();
    return matched;
  }

  resetConfirmation() {
    this.lastCandidate = null;
    this.confirmations = 0;
  }

  referenceEnd(start) {
    const { fftSize, hopSize, sampleRate } = this.template;
    return (fftSize + (start + this.queryFrames - 1) * hopSize) / sampleRate;
  }

  findBestCandidate() {
    const { bands, queryFrames, candidateCount } = this;
    const queryMeans = new Float64Array(bands);
    const queryNorms = new Float64Array(bands);
    const centered = new Float32Array(queryFrames * bands);

    for (let band = 0; band < bands; band += 1) {
      let sum = 0;
      for (let frame = 0; frame < queryFrames; frame += 1) sum += this.frames[frame][band];
      const mean = sum / queryFrames;
      queryMeans[band] = mean;
      let squareSum = 0;
      for (let frame = 0; frame < queryFrames; frame += 1) {
        const value = this.frames[frame][band] - mean;
        centered[frame * bands + band] = value;
        squareSum += value * value;
      }
      queryNorms[band] = Math.sqrt(squareSum);
    }

    const scores = new Float32Array(candidateCount);
    for (let start = 0; start < candidateCount; start += 1) {
      let score = 0;
      for (let band = 0; band < bands; band += 1) {
        let dot = 0;
        for (let frame = 0; frame < queryFrames; frame += 1) {
          const queryIndex = frame * bands + band;
          const referenceIndex = (start + frame) * bands + band;
          dot += centered[queryIndex] * (this.reference[referenceIndex] - this.referenceMeans[start * bands + band]);
        }
        const denominator = queryNorms[band] * this.referenceNorms[start * bands + band];
        score += denominator > 1e-8 ? dot / denominator : 0;
      }
      scores[start] = score / bands;
    }

    let bestStart = 0;
    for (let start = 1; start < candidateCount; start += 1) {
      if (scores[start] > scores[bestStart]) bestStart = start;
    }
    let runnerUp = -1;
    const exclusion = Math.max(4, Math.floor(queryFrames / 4));
    for (let start = 0; start < candidateCount; start += 1) {
      if (Math.abs(start - bestStart) > exclusion && scores[start] > runnerUp) runnerUp = scores[start];
    }
    return {
      start: bestStart,
      score: scores[bestStart],
      margin: scores[bestStart] - Math.max(0, runnerUp)
    };
  }
}
