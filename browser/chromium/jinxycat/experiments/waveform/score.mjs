// Score aligned forecast PCM. No time search, gain fit, or future-dependent gating.
import { readFileSync } from 'node:fs';
import { utterances } from './corpus.mjs';
import { WaveformForecast, LEADS, HOP, HISTORY, SIZE, RATE, spectrum, logBands } from './forecast.mjs';
const model = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const methods = ['predict', 'repeat', 'zero'];
const sum = () => ({ error: 0, target: 0, output: 0, cross: 0, logError: 0, bands: 0 });
const totals = LEADS.map(() => Object.fromEntries(methods.map(m => [m, sum()])));
const speakers = new Set(), times = [], zero = new Float32Array(SIZE);
let count = 0;
function score(acc, truth, actual, reference) {
  for (let i = 0; i < SIZE; i++) {
    acc.error += (actual[i] - truth[i]) ** 2;
    acc.cross += actual[i] * truth[i];
    acc.output += actual[i] ** 2;
    acc.target += truth[i] ** 2;
  }
  const bands = logBands(spectrum(actual, SIZE).power);
  for (let i = 0; i < bands.length; i++) acc.logError += Math.abs(bands[i] - reference[i]);
  acc.bands += bands.length;
}
for (const { speaker, samples } of utterances('dev')) {
  // Disjoint scoring blocks, same cutoffs across models and leads. Two consecutive
  // hops are each forecast from a prefix ending lead milliseconds before that hop.
  for (let t = HISTORY + HOP; t + RATE / 2 + SIZE <= samples.length; t += 4000) {
    speakers.add(speaker);
    for (const [index, lead] of LEADS.entries()) {
      const stream = new WaveformForecast(model, lead);
      const prediction = new Float32Array(SIZE);
      for (let end = t - HISTORY; end <= t + HOP; end += HOP) {
        const start = performance.now();
        const frame = stream.push(samples.subarray(end - HOP, end));
        if (end >= t) {
          times.push(performance.now() - start);
          prediction.set(frame, end - t);
        }
      }
      const start = t + lead * RATE / 1000, truth = samples.subarray(start, start + SIZE);
      const reference = logBands(spectrum(truth, SIZE).power);
      const scores = totals[index];
      score(scores.predict, truth, prediction, reference);
      score(scores.repeat, truth, samples.subarray(t - SIZE, t), reference);
      score(scores.zero, truth, zero, reference);
    }
    count++;
  }
}
const round = x => +x.toFixed(5);
times.sort((a, b) => a - b);
console.log({ speakers: speakers.size, windows: count, hopP95ms: round(times[Math.floor(times.length * 0.95)]) });
console.table(LEADS.flatMap((lead, i) => methods.map(method => {
  const v = totals[i][method];
  return { lead, method, relativeMSE: round(v.error / v.target), correlation: v.output ? round(v.cross / Math.sqrt(v.output * v.target)) : null,
    bandMAEdB: round(20 / Math.LN10 * v.logError / v.bands) };
})));
