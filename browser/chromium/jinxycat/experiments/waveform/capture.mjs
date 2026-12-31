import { RATE, SampleForecast } from './samples.mjs';
import { Decimator, ForecastQueue } from './timing.mjs';

// A silent worklet. Only completed forecasts and their later targets reach
// the review page, on the same sample clock and with no post-hoc time shift.
class ForecastCapture extends AudioWorkletProcessor {
  constructor({ processorOptions: { weights, delay, seconds = 8 } }) {
    super();
    if (sampleRate !== RATE && sampleRate !== 48000) throw Error('Unsupported input rate');
    this.maxSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 8;
    this.converter = sampleRate === 48000 ? new Decimator() : null;
    this.queue = new ForecastQueue(new SampleForecast(weights, delay), delay, { seconds: this.maxSeconds });
    this.nextFrame = null;
    this.started = false;
    this.reachedCap = false;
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
    const review = this.queue.review();
    review.reachedCap = this.reachedCap;
    review.maxSeconds = this.maxSeconds;
    this.port.postMessage(review, [
      review.actual.buffer,
      review.predicted.buffer,
      review.gated.buffer,
      review.played.buffer,
      review.fullActual.buffer,
      review.fullPredicted.buffer,
      review.fullGated.buffer,
      review.rawPresent.buffer,
    ]);
  }

  process(inputs) {
    if (this.done) return false;
    const input = inputs?.[0];
    const mic = input?.[0];
    if (!mic || mic.length === 0) {
      if (this.started || this.nextFrame !== null) {
        return this.abort('Input discontinuity — recording could not keep up and was discarded.');
      }
      return true;
    }
    if (typeof currentFrame === 'number') {
      if (this.nextFrame !== null && this.nextFrame !== currentFrame) {
        return this.abort('Input discontinuity — recording could not keep up and was discarded.');
      }
      this.nextFrame = currentFrame + mic.length;
    }
    this.started = true;
    for (let s = 0; s < mic.length; s++) {
      const sample = mic[s];
      if (!Number.isFinite(sample)) return this.abort('Non-finite input sample. Recording discarded.');
      const x = this.converter ? this.converter.push(sample) : sample;
      if (x === null) continue;
      if (!this.queue.push(x)) {
        this.reachedCap = true;
        this.finish();
        return false;
      }
    }
    const { cursor } = this.queue;
    if (cursor % 3200 === 0) this.port.postMessage({ seconds: cursor / RATE });
    return true;
  }
}
registerProcessor('forecast-capture', ForecastCapture);
