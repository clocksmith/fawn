import { BLOCK, RATE, SampleForecast } from './samples.mjs';

import { Decimator, StopGate } from './timing.mjs';

// A silent worklet. Only completed forecasts and their later targets reach
// the review page, on the same sample clock and with no post-hoc time shift.
class ForecastCapture extends AudioWorkletProcessor {
  constructor({ processorOptions: { weights, delay } }) {
    super();
    if (sampleRate !== RATE && sampleRate !== 48000) throw Error('Unsupported input rate');
    this.converter = sampleRate === 48000 ? new Decimator() : null;
    this.gate = new StopGate();
    this.nextFrame = null;
    this.predictor = new SampleForecast(weights, delay);
    this.offset = delay * RATE / 1000;
    this.block = new Float32Array(BLOCK);
    this.actual = new Float32Array(8 * RATE);
    this.predicted = new Float32Array(this.actual.length);
    this.gated = new Float32Array(this.actual.length);
    this.cursor = 0;
    this.first = null;
    this.port.onmessage = () => this.finish();
  }

  finish() {
    if (this.done) return;
    this.done = true;
    const first = this.first ?? this.cursor;
    const actual = this.actual.slice(first, this.cursor);
    const predicted = this.predicted.slice(first, this.cursor);
    const gated = this.gated.slice(first, this.cursor);
    this.port.postMessage({ actual, predicted, gated, stops: this.gate.stops },
      [actual.buffer, predicted.buffer, gated.buffer]);
  }

  process([input]) {
    if (this.done) return false;
    const mic = input[0];
    if (!mic) return true;
    if (typeof currentFrame === 'number') {
      if (this.nextFrame !== null && this.nextFrame !== currentFrame) {
        this.done = true;
        this.port.postMessage({ error: 'Input discontinuity. Recording discarded.' });
        return false;
      }
      this.nextFrame = currentFrame + mic.length;
    }
    for (const sample of mic) {
      const x = this.converter ? this.converter.push(sample) : sample;
      if (x === null) continue;
      this.block[this.cursor % BLOCK] = x;
      this.actual[this.cursor++] = x;
      if (this.cursor === this.actual.length) { this.finish(); return false; }
      if (this.cursor % BLOCK !== 0) continue;
      const frame = this.predictor.push(this.block);
      const target = this.cursor + this.offset;
      if (frame && target + BLOCK <= this.predicted.length) {
        this.first ??= target;
        this.gate.inspect(this.block, this.predicted, this.cursor - BLOCK, this.first, target);
        this.predicted.set(frame, target);
        for (let i = 0; i < BLOCK; i++) this.gated[target+i] = this.gate.sample(frame[i]);
      }
    }
    if (this.cursor % 3200 === 0) this.port.postMessage({ seconds: this.cursor / RATE });
    return true;
  }
}
registerProcessor('forecast-capture', ForecastCapture);
