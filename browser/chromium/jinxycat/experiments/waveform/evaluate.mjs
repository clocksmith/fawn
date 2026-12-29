// Independent scoring. A candidate gets a private copy of the prefix only.
// Usage: node evaluate.mjs mask.json [candidate.mjs] [stride] [comma-separated leads]
import { pcm16, validateBlock } from './pcm.mjs';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { BLOCK, PAST, RATE, history, render } from './samples.mjs';
import { utterances } from './corpus.mjs';

const [maskFile, candidate, step = '1', subset] = process.argv.slice(2);
const { ranges, counts } = JSON.parse(readFileSync(maskFile, 'utf8'));
const { waveformP50Pct: targets } = JSON.parse(readFileSync(new URL('targets.json', import.meta.url)));
const leads = subset ? subset.split(',').map(Number) : Object.keys(targets).map(Number);
const stride = Number(step);
if (!Number.isSafeInteger(stride) || stride < 1 || leads.some(ms => !targets[ms])) throw Error('Invalid stride or lead');
const width = RATE / 10;
const first = PAST + RATE / 2; // Match distribution.mjs grid, including its 500 ms history allowance.
const base = JSON.parse(readFileSync(new URL('samples.json', import.meta.url)));
const module = candidate && candidate !== '-' ? await import(pathToFileURL(candidate)) : null;
const predict = module ? module.predict : (past, ms) => render(history(past), ms, base[ms]);
if (module?.createPredictor && leads.length !== 1) {
  throw Error('Use one process per streaming horizon to isolate predictor state');
}
const rows = leads.map(() => ({ reductions: [], digital: [], silent: 0, ceilings: [], times: [], energy: 0, error: 0 }));
const speakers = new Set(), sentences = new Set();
let eligible = 0, quiet = 0, excluded = 0;
for (const { key, speaker, start, samples } of utterances('dev')) {
  // Match the old grid with real, complete frames only. Drop the first 64 samples.
  const stream = module?.createPredictor?.(leads[0]);
  let cursor = first % BLOCK;
  for (let t = first; t + width <= samples.length; t += width) {
    const span = ranges[key].find(([a, b]) => start + t - first >= a && start + t + width <= b);
    if (!span) { excluded++; continue; }
    let energy = 0;
    for (let i = t; i < t + width; i++) energy += samples[i] ** 2;
    if (energy < width * 1e-6) { quiet++; continue; }
    if (eligible++ % stride) continue;
    speakers.add(speaker);
    sentences.add(span);
    for (const [j, ms] of leads.entries()) {
      const row = rows[j];
      let error = 0, digitalError = 0, nonzero = false, dot = 0, power = 0;
      for (let i = 0; i < width; i += BLOCK) {
        const end = t + i - ms * RATE / 1000;
        // Never hand a subarray backed by the complete recording to a model.
        if (stream) {
          while (cursor + BLOCK < end) {
            stream.step(samples.slice(cursor, cursor + BLOCK));
            cursor += BLOCK;
          }
          if (cursor + BLOCK !== end) throw Error('Non-monotonic stream');
          cursor = end;
        }
        const past = samples.slice(end - (stream ? BLOCK : PAST), end);
        const begin = performance.now();
        const out = stream ? stream.step(past) : predict(past, ms);
        const elapsed = performance.now() - begin;
        if ((row.reductions.length * (width / BLOCK) + i / BLOCK) % 17 === 0) row.times.push(elapsed);
        validateBlock(out, BLOCK);
        for (let k = 0; k < BLOCK; k++) {
          const value = pcm16(out[k]);
          if (value !== 0) nonzero = true;
          digitalError += (samples[t + i + k] - value / 32768) ** 2;
          dot += samples[t + i + k] * out[k];
          power += out[k] ** 2;
          error += (samples[t + i + k] - out[k]) ** 2;
        }
      }
      // Diagnostic only. This retrospective bound cannot alter emitted audio or its score.
      row.ceilings.push(power ? 100 * Math.max(0, dot) ** 2 / (energy * power) : 0);
      row.reductions.push(100 * (1 - error / energy));
      row.digital.push(100 * (1 - digitalError / energy));
      if (!nonzero) row.silent++;
      row.energy += energy;
      row.error += error;
    }
  }
}
if (!eligible) throw Error('No valid windows');
const round = x => +x.toFixed(4);
const percentile = (xs, p) => round(xs[Math.ceil(p * xs.length) - 1]);
const results = rows.map(({ reductions, digital, silent, ceilings, times, error, energy }, j) => {
  reductions.sort((a, b) => a - b);
  digital.sort((a, b) => a - b);
  ceilings.sort((a, b) => a - b);
  times.sort((a, b) => a - b);
  const ms = leads[j], target = targets[ms];
  return { ms, target, p10: percentile(reductions, 0.1), p50: percentile(reductions, 0.5),
    p90: percentile(reductions, 0.9), pooled: round(100 * (1 - error / energy)),
    meetsPct: round(100 * reductions.filter(x => x >= target).length / reductions.length),
    pcm16P50: percentile(digital, 0.5), silentWindows: silent,
    gainOnlyBoundP50: percentile(ceilings, 0.5),
    computeP95ms: percentile(times, 0.95) };
});
console.log(JSON.stringify({ counts, stride, eligible, quiet, excluded, scored: rows[0].reductions.length,
  speakers: speakers.size, sentences: sentences.size, results }, null, 2));
