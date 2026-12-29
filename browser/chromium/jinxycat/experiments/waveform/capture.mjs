import { BLOCK, PAST, RATE, SampleForecast } from './samples.mjs';

import { Decimator, StopGate } from './timing.mjs';

const WARM = Math.ceil(PAST / BLOCK) * BLOCK; // 65 ms predictor context warmup at 16 kHz

// A silent worklet. Only completed forecasts and their later targets reach
// the review page, on the same sample clock and with no post-hoc time shift.
// Raw `predicted` stays unmuted for scoring; `gated` commits at most one 5 ms
// block (<= 15 ms cap) ahead of the live cursor, flushes/fades at `cursor` on
// abandonment, and invalidates pre-stop/held queued predictions until a fresh
// post-stop predictor context re-arms `eligibleFrom`.
class ForecastCapture extends AudioWorkletProcessor {
  constructor({ processorOptions: { weights, delay } }) {
    super();
    if (sampleRate !== RATE && sampleRate !== 48000) throw Error('Unsupported input rate');
    this.converter = sampleRate === 48000 ? new Decimator() : null;
    this.gate = new StopGate();
    this.nextFrame = null;
    this.started = false;
    this.predictor = new SampleForecast(weights, delay);
    this.offset = delay * RATE / 1000;
    this.block = new Float32Array(BLOCK);
    this.actual = new Float32Array(8 * RATE);
    this.predicted = new Float32Array(this.actual.length);
    this.gated = new Float32Array(this.actual.length);
    this.cursor = 0;
    this.first = null;
    this.written = 0;
    this.eligibleFrom = 0;
    this.port.onmessage = () => this.finish();
  }

  abort(error) {
    if (this.done) return false;
    this.done = true;
    this.port.postMessage({ error });
    return false;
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

  process(inputs) {
    if (this.done) return false;
    const input = inputs?.[0];
    const mic = input?.[0];
    if (!mic || mic.length === 0) {
      if (this.started || this.nextFrame !== null) {
        return this.abort('Input discontinuity. Recording discarded.');
      }
      return true;
    }
    if (typeof currentFrame === 'number') {
      if (this.nextFrame !== null && this.nextFrame !== currentFrame) {
        return this.abort('Input discontinuity. Recording discarded.');
      }
      this.nextFrame = currentFrame + mic.length;
    }
    this.started = true;
    for (let s = 0; s < mic.length; s++) {
      const sample = mic[s];
      if (!Number.isFinite(sample)) return this.abort('Non-finite input sample. Recording discarded.');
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
        this.predicted.set(frame, target);
        this.written = target + BLOCK;
      }
      const lookupFirst = Math.max(this.first ?? Infinity, this.eligibleFrom);
      const stopped = this.gate.inspect(this.block, this.predicted, this.cursor - BLOCK, lookupFirst, this.written);
      if (stopped) {
        // Invalidate pre-stop and during-stop queued predictions (including during startup
        // before `this.first`) plus any forecast whose 64 ms context overlaps abandoned audio.
        this.eligibleFrom = Math.max(this.eligibleFrom, this.cursor + WARM + this.offset);
      }
      if (this.first !== null && this.cursor >= this.first) {
        const end = Math.min(this.gated.length, this.cursor + BLOCK);
        if (stopped || (this.cursor < this.eligibleFrom && this.gate.gainIndex > 0)) {
          this.gate.held = true;
          for (let i = this.cursor; i < end; i++) {
            this.gated[i] = this.gate.gainIndex > 0 ? this.gate.sample(this.predicted[i]) : 0;
          }
        } else if (this.cursor >= this.eligibleFrom) {
          for (let i = this.cursor; i < end; i++) {
            this.gated[i] = this.gate.sample(this.predicted[i]);
          }
        }
      }
    }
    if (this.cursor % 3200 === 0) this.port.postMessage({ seconds: this.cursor / RATE });
    return true;
  }
}
registerProcessor('forecast-capture', ForecastCapture);
