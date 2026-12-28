// Direct sample regression. Each column is a resampling of prior PCM, weighted
// by a property measured before the cutoff. No reference, text or pitch labels.
export const DELAYS = [5, 10, 20, 40, 80, 100, 250, 500];
export const BLOCK = 80, PAST = 1024, RATE = 16000;
const MIN = 40, MAX = 240;

function correlation(x, lag, end, length, stride) {
  let aa = 1e-12, bb = 1e-12, ab = 0;
  for (let i = end - length; i < end; i += stride) {
    const a = x[i], b = x[i - lag];
    aa += a * a; bb += b * b; ab += a * b;
  }
  return ab / Math.sqrt(aa * bb);
}

function peak(x, lag, end, length) {
  const at = n => correlation(x, n, end, length, 1);
  let best = lag, score = at(best);
  for (let i = lag - 3; i <= lag + 3; i++) {
    const c = at(i);
    if (c > score) { best = i; score = c; }
  }
  const l = at(best - 1), r = at(best + 1);
  const curvature = 2 * score - l - r;
  return { lag: best + (curvature > 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (r - l) / curvature)) : 0), score };
}

export function history(x) {
  if (x.length !== PAST) throw RangeError('Expected 64 ms at 16 kHz');
  let best = MIN, top = -1;
  for (let lag = MIN; lag <= MAX; lag += 2) {
    const c = correlation(x, lag, PAST, 320, 3);
    if (c > top + 0.025) { best = lag; top = c; }
  }
  const recent = peak(x, best, PAST, 240);
  const prior = peak(x, best, PAST - 240, 240);
  const q = Math.max(0, recent.score);
  const change = Math.max(-0.04, Math.min(0.04, 1 - prior.lag / recent.lag));
  let old = 1e-9, now = 1e-9;
  const integral = new Float64Array(PAST + 1);
  for (let i = 0; i < PAST; i++) {
    integral[i + 1] = integral[i] + x[i];
    if (i >= PAST - 160) now += x[i] ** 2;
    else if (i >= PAST - 320) old += x[i] ** 2;
  }
  return { x, integral, period: recent.lag, change, q, stability: Math.max(0, prior.score) * q,
    slope: (now - old) / (now + old) };
}

export const DIM = 12;
export function basis(state, offset, out) {
  const { x, integral, period, change, q, stability, slope } = state;
  // Wrap by whole periods far enough back to interpolate without reading new samples.
  const at = t => PAST + t - Math.ceil((t + 2) / period) * period;
  const read = t => {
    const i = Math.floor(t);
    return x[i] + (t - i) * (x[i + 1] - x[i]);
  };
  const pos = at(offset);
  const a = read(pos), b = read(pos - period);
  const width = Math.round(period / 5), center = Math.round(pos - period);
  const low = (integral[center + width + 1] - integral[center - width]) / (2 * width + 1);
  const glide = read(at(offset - change * offset * (offset + period) / 480));
  out[0] = a; out[1] = a * q; out[2] = a * q ** 4;
  out[3] = a * slope; out[4] = a * stability;
  out[5] = b; out[6] = b * q;
  out[7] = low; out[8] = low * q; out[9] = low * stability;
  out[10] = glide; out[11] = glide * q;
}

export class SampleForecast {
  constructor(weights, delay) {
    if (!DELAYS.includes(delay) || weights[delay]?.length !== DIM) throw RangeError('Invalid sample model');
    this.weights = weights[delay];
    this.delay = delay;
    this.pcm = new Float32Array(PAST);
    this.count = 0;
  }

  // A 5 ms input block produces the predicted 5 ms beginning at end + delay.
  push(block) {
    if (block.length !== BLOCK) throw RangeError('Expected 5 ms at 16 kHz');
    this.pcm.copyWithin(0, BLOCK);
    this.pcm.set(block, PAST - BLOCK);
    this.count += BLOCK;
    if (this.count < PAST) return null;
    return render(history(this.pcm), this.delay, this.weights);
  }
}

export function render(state, delay, weights) {
  const vector = new Float64Array(DIM), out = new Float32Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) {
    basis(state, delay * RATE / 1000 + i, vector);
    let value = 0;
    for (let k = 0; k < DIM; k++) value += weights[k] * vector[k];
    out[i] = Math.max(-1, Math.min(1, value));
  }
  return out;
}
