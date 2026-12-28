// Strictly causal waveform experts. Input: the 1024 samples before the cutoff.
import { readFileSync } from 'node:fs';
import { PAST, BLOCK, RATE, DIM, history, basis } from './samples.mjs';

const old = JSON.parse(readFileSync(new URL('./samples.json', import.meta.url)));
export const ORDERS = [32, 128, 256];
export const EXPERTS = ORDERS.length + 5, STATE = 14;

// Burg recursion over all 1024 samples, snapshotting coefficients at each order.
export function burg(x) {
  const top = ORDERS.at(-1), f = Float64Array.from(x), b = Float64Array.from(x);
  let a = new Float64Array(top + 1), next = new Float64Array(top + 1);
  a[0] = 1;
  const models = []; let gain = 1; const gains = [];
  for (let m = 1; m <= top; m++) {
    let num = 0, den = 1e-9;
    for (let i = m; i < PAST; i++) { num += f[i] * b[i - 1]; den += f[i] * f[i] + b[i - 1] * b[i - 1]; }
    const k = -2 * num / den;
    for (let i = PAST - 1; i >= m; i--) {
      const u = f[i], v = b[i - 1];
      f[i] = u + k * v; b[i] = v + k * u;
    }
    for (let i = 0; i <= m; i++) next[i] = a[i] + k * a[m - i];
    [a, next] = [next, a];
    gain *= 1 - k * k;
    if (ORDERS.includes(m)) { models.push(Float64Array.from(a.subarray(1, m + 1))); gains.push(gain); }
  }
  return { models, gains };
}

export function analyse(past) {
  let e = 0;
  for (let i = 0; i < PAST; i++) e += past[i] * past[i];
  const rms = Math.sqrt(e / PAST) + 1e-6, x = new Float32Array(PAST);
  for (let i = 0; i < PAST; i++) x[i] = past[i] / rms;
  const s = history(x), { models, gains } = burg(x);
  const level = n => { let v = 1e-4; for (let i = PAST - n; i < PAST; i++) v += x[i] * x[i]; return Math.log(v / n); };
  let zc = 0; for (let i = PAST - 319; i < PAST; i++) if ((x[i] < 0) !== (x[i - 1] < 0)) zc++;
  const state = [s.q, s.q ** 4, s.stability, s.change * 25, s.slope, s.period / 240, ...gains.map(g => Math.log10(g + 1e-6)),
    level(80), level(160), level(320), zc / 160, Math.log10(rms) + 2];
  return { rms, x, s, models, state };
}

// Autoregressive continuation for n samples, bounded so that it cannot run away.
export function extend(x, a, n) {
  const p = a.length, y = new Float64Array(p + n);
  for (let i = 0; i < p; i++) y[i] = x[PAST - p + i];
  for (let i = p; i < p + n; i++) {
    let v = 0;
    for (let k = 0; k < p; k++) v -= a[k] * y[i - 1 - k];
    y[i] = v > 8 ? 8 : v < -8 ? -8 : v;
  }
  return y.subarray(p);
}

// Writes EXPERTS rows of 80 normalised samples for one lead.
const col = new Float64Array(DIM);
export function experts(an, ms, out, tails = an.models.map(a => extend(an.x, a, ms * RATE / 1000 + BLOCK))) {
  const at = ms * RATE / 1000, w = old[ms];
  for (let i = 0; i < BLOCK; i++) {
    basis(an.s, at + i, col);
    let v = 0; for (let k = 0; k < DIM; k++) v += w[k] * col[k];
    for (let m = 0; m < tails.length; m++) out[m * BLOCK + i] = tails[m][at + i];
    out[3 * BLOCK + i] = v; out[4 * BLOCK + i] = col[0]; out[5 * BLOCK + i] = col[5];
    out[6 * BLOCK + i] = col[7]; out[7 * BLOCK + i] = col[10];
  }
}
