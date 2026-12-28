// A 16 kHz causal waveform forecaster. No transcript or reference utterance.
// Each frame ends at t. The returned PCM starts at t + lead, with no shift for scoring.
export const RATE = 16000;
export const LEADS = [100, 250, 500];
export const SIZE = 512, HOP = SIZE / 2, HISTORY = SIZE + 1024;
const BINS = HOP + 1;
const EDGES = [0, 4, 7, 10, 13, 17, 22, 28, 36, 46, 58, 74, 94, 120, 152, 194, BINS];
export const BANDS = EDGES.length - 1;
const TAU = 2 * Math.PI;
const window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(TAU * i / SIZE));
const cos = window.map((_, i) => Math.cos(TAU * i / SIZE));
const sin = window.map((_, i) => Math.sin(TAU * i / SIZE));
const reverse = window.map((_, i) => {
  let n = 0;
  for (let k = 1; k < SIZE; k *= 2) { n = n * 2 + (i & 1); i >>= 1; }
  return n;
});

function fft(re, im, inverse = false) {
  for (let i = 0; i < SIZE; i++) {
    const j = reverse[i];
    if (i < j) {
      const a = re[i], b = im[i];
      re[i] = re[j]; im[i] = im[j]; re[j] = a; im[j] = b;
    }
  }
  for (let width = 2; width <= SIZE; width *= 2) {
    for (let start = 0; start < SIZE; start += width) {
      for (let i = start, k = 0; i < start + width / 2; i++, k += SIZE / width) {
        const j = i + width / 2, c = cos[k], s = inverse ? sin[k] : -sin[k];
        const a = re[j] * c - im[j] * s, b = re[j] * s + im[j] * c;
        re[j] = re[i] - a; im[j] = im[i] - b;
        re[i] += a; im[i] += b;
      }
    }
  }
}

// Bin energies include both halves of the real signal's spectrum.
export function spectrum(pcm, end) {
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  for (let i = 0; i < SIZE; i++) re[i] = window[i] * pcm[end - SIZE + i];
  fft(re, im);
  const power = new Float64Array(BANDS);
  for (let band = 0; band < BANDS; band++) {
    for (let k = EDGES[band]; k < EDGES[band + 1]; k++) {
      power[band] += (re[k] ** 2 + im[k] ** 2) * (k === 0 || k === HOP ? 1 : 2);
    }
  }
  return { re, im, power };
}

export const logBands = power => power.map(p => 0.5 * Math.log(p + 1e-8));
export function analyze(pcm, end) {
  if (end < HISTORY || end > pcm.length) throw RangeError('Need 96 ms of history');
  const now = spectrum(pcm, end);
  const frames = [now, ...[128, 384, 1024].map(lag => spectrum(pcm, end - lag))];
  const features = Float64Array.of(1, ...frames.flatMap(frame => [...logBands(frame.power)]));
  return { now, previous: frames[1], features };
}

export function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

// Advance the phase of each spectral peak. Use its local phase offset for neighboring
// bins too, so one harmonic does not break apart across multiple FFT bins.
export function synthesize(state, lead, weights) {
  const { now, previous, features } = state;
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  const energy = now.re.map((x, i) => x * x + now.im[i] ** 2);
  const offset = SIZE + lead * RATE / 1000;
  let band = 0, gain = 0;
  for (let k = 0; k < BINS; k++) {
    if (k === EDGES[band]) {
      const forecast = dot(weights[band], features);
      // Do not amplify microphone noise or invent audio during digital silence.
      gain = Math.min(4, Math.exp(forecast - features[1 + band]));
      band++;
    }
    let p = k;
    for (let i = Math.max(0, k - 2); i <= Math.min(HOP, k + 2); i++) {
      if (energy[i] > energy[p]) p = i;
    }
    const phase = Math.atan2(now.im[p], now.re[p]) - Math.atan2(previous.im[p], previous.re[p]);
    const bin = TAU * p / SIZE;
    const residual = phase - bin * 128;
    const omega = bin + (residual - TAU * Math.round(residual / TAU)) / 128;
    const c = Math.cos(omega * offset) * gain, s = Math.sin(omega * offset) * gain;
    re[k] = now.re[k] * c - now.im[k] * s;
    im[k] = k === 0 || k === HOP ? 0 : now.im[k] * c + now.re[k] * s;
    if (k > 0 && k < HOP) { re[SIZE - k] = re[k]; im[SIZE - k] = -im[k]; }
  }
  fft(re, im, true);
  return re.map(x => x / SIZE);
}

export class WaveformForecast {
  constructor(model, lead) {
    if (!LEADS.includes(lead) || !model[lead]) throw RangeError('Unknown forecast lead');
    this.lead = lead;
    this.weights = model[lead];
    this.history = new Float32Array(HISTORY);
    this.tail = new Float32Array(HOP);
    this.count = 0;
  }

  // Stream one hop per call. The previous tail was predicted 16 ms earlier.
  push(samples) {
    if (samples.length !== HOP) throw RangeError('Expected 256 input samples');
    this.history.copyWithin(0, HOP);
    this.history.set(samples, HISTORY - HOP);
    this.count += HOP;
    if (this.count < HISTORY) return null;
    const frame = synthesize(analyze(this.history, HISTORY), this.lead, this.weights);
    const out = this.tail.map((x, i) => Math.max(-1, Math.min(1, x + frame[i])));
    this.tail.set(frame.subarray(HOP));
    return this.count === HISTORY ? null : out;
  }
}
