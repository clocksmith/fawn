import { BLOCK, RATE, SampleForecast } from './samples.mjs';

// A silent worklet. Only completed forecasts and their later targets reach
// the review page, on the same sample clock and with no post-hoc time shift.
class ForecastCapture extends AudioWorkletProcessor {
  constructor({ processorOptions: { weights, delay } }) {
    super();
    if (sampleRate !== RATE) throw Error('Waveform Lab requires 16 kHz audio');
    this.predictor = new SampleForecast(weights, delay);
    this.offset = delay * RATE / 1000;
    this.block = new Float32Array(BLOCK);
    this.actual = new Float32Array(8 * RATE);
    this.predicted = new Float32Array(this.actual.length);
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
    this.port.postMessage({ actual, predicted }, [actual.buffer, predicted.buffer]);
  }

  process([input]) {
    if (this.done) return false;
    const mic = input[0];
    if (!mic) return true;
    for (const x of mic) {
      this.block[this.cursor % BLOCK] = x;
      this.actual[this.cursor++] = x;
      if (this.cursor === this.actual.length) { this.finish(); return false; }
      if (this.cursor % BLOCK !== 0) continue;
      const frame = this.predictor.push(this.block);
      const target = this.cursor + this.offset;
      if (frame && target + BLOCK <= this.predicted.length) {
        this.first ??= target;
        this.predicted.set(frame, target);
      }
    }
    if (this.cursor % 3200 === 0) this.port.postMessage({ seconds: this.cursor / RATE });
    return true;
  }
}
registerProcessor('forecast-capture', ForecastCapture);
