// Sanity checks on a digital predictor before any corpus evaluation.
// Only a detached 64 ms prefix crosses the module boundary.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { history, render, PAST, BLOCK, RATE } from './samples.mjs';

const model = JSON.parse(readFileSync(new URL('samples.json', import.meta.url)));
const { waveformP50Pct } = JSON.parse(readFileSync(new URL('targets.json', import.meta.url)));
const predict = process.argv[2] ? (await import(pathToFileURL(process.argv[2]))).predict
  : (past, ms) => render(history(past), ms, model[ms]);
const leads = Object.keys(waveformP50Pct).map(Number);

function run(pcm, t, ms) {
  const past = pcm.slice(t - PAST, t);
  const out = predict(past, ms);
  assert.deepEqual(past, pcm.subarray(t - PAST, t), 'changed input');
  assert.ok(out instanceof Float32Array && out.length === BLOCK);
  assert.ok(out.every(x => Number.isFinite(x) && Math.abs(x) <= 1));
  return out.slice();
}
const zero = new Float32Array(PAST);
let seed = 42;
const noise = () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 2 ** 32) * 2 - 1;
const cut = 2 * PAST;
const results = [];
for (const lead of leads) {
  let latest = 0, active = 0;
  for (const hz of [85, 110, 150, 180, 235, 265, 320]) {
    const signal = Float32Array.from({ length: 3 * PAST }, (_, i) => {
      const phase = 2 * Math.PI * hz * i / RATE;
      return 0.12 * Math.sin(phase) + 0.06 * Math.sin(2 * phase) + 0.001 * noise();
    });
    const before = run(signal, cut, lead);
    if (before.some(x => Math.abs(x) > 0.001)) active++;
    signal.fill(0, cut);
    run(signal, cut + PAST, lead);
    assert.deepEqual(run(signal, cut, lead), before, 'forecast changed after suffix replacement or another prefix');
    assert.ok(run(zero, PAST, lead).every(x => x === 0), 'emitted on digital silence');
    for (let t = 0; t < PAST; t += BLOCK) {
      const out = run(signal, cut + t, lead);
      for (let k = 0; k < BLOCK; k++) {
        if (Math.abs(out[k]) > 0.001) latest = Math.max(latest, t + k + 1);
      }
    }
  }
  results.push({ lead, active, maxTailMs: latest * 1000 / RATE });
}
console.table(results);
