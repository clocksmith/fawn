// Direct waveform continuation. Burg predictors (orders 32, 128, 256), pitch-aligned
// copies and the previous sample model each propose the 80 samples. A small gate, trained
// on AMI train speakers only, sets eight signed gains from the 64 ms prefix. No future input.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { PAST, BLOCK, RATE, history, render } from './samples.mjs';
import { analyse, extend, experts, EXPERTS as K, STATE } from './experts.mjs';

export const LEADS = [5, 10, 20, 40];
const old = JSON.parse(readFileSync(new URL('./samples.json', import.meta.url)));
const PAIRS = K * (K + 1) / 2, SIDE = STATE + 4 * PAIRS;
// Pin the locally retained AMI gate. Refuse to report baseline output under a missing model.
const directory = join(homedir(), '.local/share/deco/speech/jinxycat-work/triangle8');
const file = readFileSync(process.env.JINXYCAT_GATE || join(directory, 'a2/candidate.bin'));
const expected = 'b30211d05c33ec3a02e61090c2c24edda9f456ccc1f2980b17afdeb3177cc9c2';
if (createHash('sha256').update(file).digest('hex') !== expected) throw Error('Expected triangle 8 A2 gate');
const raw = new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
const H = 384; let cursor = 0;
const take = n => raw.subarray(cursor, cursor += n);
const wave = take(H * PAST), waveBias = take(H), side = take(H * SIDE), sideBias = take(H);
const mid = take(H * H), midBias = take(H), gate = take(4 * K * H), gateBias = take(4 * K), prior = take(4 * K);
if (cursor !== raw.length) throw Error('Unexpected weight count');

// GELU(x) = x * Phi(x), with an erf approximation accurate to 1.5e-7.
function gelu(x) {
  const z = Math.abs(x) / Math.SQRT2, t = 1 / (1 + 0.3275911 * z);
  const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return x * 0.5 * (1 + (x < 0 ? -e : e));
}
function dot(w, row, x) {
  const n = x.length; let v = 0;
  for (let i = 0, o = row * n; i < n; i++) v += w[o + i] * x[i];
  return v;
}

export function predict(past, ms) {
  if (past.length !== PAST) throw RangeError('Expected 1024 samples');
  const lead = LEADS.indexOf(ms), out = new Float32Array(BLOCK);
  if (lead < 0) return render(history(past), ms, old[ms]);   // Longer leads keep the current model.
  let peak = 0; for (let i = 0; i < PAST; i++) { if (!Number.isFinite(past[i])) return out; peak = Math.max(peak, Math.abs(past[i])); }
  if (peak < 1e-5) return out;
  const an = analyse(past), tails = an.models.map(a => extend(an.x, a, LEADS.at(-1) * RATE / 1000 + BLOCK));
  const sideIn = new Float32Array(SIDE); sideIn.set(an.state);
  let mine, at = STATE;
  for (let h = 0; h < 4; h++) {
    const e = new Float32Array(K * BLOCK); experts(an, LEADS[h], e, tails);
    if (h === lead) mine = e;
    for (let a = 0; a < K; a++) for (let b = a; b < K; b++) {
      let v = 0; for (let i = 0; i < BLOCK; i++) v += e[a * BLOCK + i] * e[b * BLOCK + i];
      v /= BLOCK; sideIn[at++] = Math.sign(v) * Math.log1p(4 * Math.abs(v));
    }
  }
  const u = new Float32Array(H), v = new Float32Array(H);
  for (let i = 0; i < H; i++) u[i] = gelu(dot(wave, i, an.x) + waveBias[i] + dot(side, i, sideIn) + sideBias[i]);
  for (let i = 0; i < H; i++) v[i] = u[i] + gelu(dot(mid, i, u) + midBias[i]);
  for (let k = 0; k < K; k++) {
    const row = lead * K + k, g = prior[row] + gateBias[row] + dot(gate, row, v);
    for (let i = 0; i < BLOCK; i++) out[i] += g * mine[k * BLOCK + i];
  }
  for (let i = 0; i < BLOCK; i++) out[i] = Math.max(-1, Math.min(1, out[i] * an.rms));
  return out;
}
