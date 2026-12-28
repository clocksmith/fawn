// Score consecutive 5 ms predictions in 100 ms target windows. At every lead,
// use identical target samples, including across speech onsets and pauses.
import { readFileSync } from 'node:fs';
import { DELAYS, BLOCK, PAST, RATE, history, render } from './samples.mjs';
import { utterances } from './corpus.mjs';

const model = JSON.parse(readFileSync(new URL('./samples.json', import.meta.url)));
const width = RATE / 10;
const first = PAST + Math.max(...DELAYS) * RATE / 1000;
const values = DELAYS.map(() => []);
const speakers = DELAYS.map(() => new Map());
let quiet = 0;
for (const { speaker, samples } of utterances('dev')) {
  // Reuse prefix analyses for overlapping histories without exposing future samples.
  const cache = new Map();
  for (let t = first; t + width <= samples.length; t += width) {
    let energy = 0;
    for (let i = 0; i < width; i++) energy += samples[t + i] ** 2;
    // A reporting mask only. It never enters the predictor.
    if (energy < width * 1e-6) { quiet++; continue; }
    for (const [index, ms] of DELAYS.entries()) {
      let error = 0;
      for (let i = 0; i < width; i += BLOCK) {
        const end = t + i - ms * RATE / 1000;
        if (!cache.has(end)) cache.set(end, history(samples.subarray(end - PAST, end)));
        const forecast = render(cache.get(end), ms, model[ms]);
        for (let k = 0; k < BLOCK; k++) error += (forecast[k] - samples[t + i + k]) ** 2;
      }
      const reduction = 100 * (1 - error / energy);
      values[index].push(reduction);
      const bySpeaker = speakers[index];
      if (!bySpeaker.has(speaker)) bySpeaker.set(speaker, []);
      bySpeaker.get(speaker).push(reduction);
    }
    for (const key of cache.keys()) if (key < t + width - (first - PAST)) cache.delete(key);
  }
}
function summary(rows) {
  rows.sort((a, b) => a - b);
  const quantile = p => rows[Math.ceil(rows.length * p) - 1];
  const fraction = threshold => 100 * rows.filter(x => x > threshold).length / rows.length;
  return { p10: quantile(.1), p25: quantile(.25), median: quantile(.5), p75: quantile(.75), p90: quantile(.9),
    p99: quantile(.99), aboveZero: fraction(0), above10: fraction(10), above25: fraction(25), above50: fraction(50) };
}
const results = DELAYS.map((ms, i) => {
  const medians = [...speakers[i].values()].map(rows => summary(rows).median);
  return { ms, ...summary(values[i]), minSpeakerMedian: Math.min(...medians), maxSpeakerMedian: Math.max(...medians) };
});
console.log(JSON.stringify({ windows: values[0].length, quiet, speakers: speakers[0].size, results }, null, 2));
