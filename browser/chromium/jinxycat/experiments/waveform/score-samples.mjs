import { readFileSync } from 'node:fs';
import { DELAYS, BLOCK, PAST, RATE, history, render } from './samples.mjs';
import { utterances } from './corpus.mjs';

const periodic = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const model = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const totals = DELAYS.map(() => new Map());
const steady = process.argv.includes('--steady');
let n = 0, offered = 0;
for (const { speaker, samples } of utterances('dev')) {
  for (let t = PAST; t + RATE / 2 + BLOCK <= samples.length; t += 400) {
    const state = history(samples.subarray(t - PAST, t));
    offered++;
    if (steady && (state.stability < 0.85 || Math.abs(state.change) > 0.005 || Math.abs(state.slope) > 0.2)) continue;
    for (const [index, delay] of DELAYS.entries()) {
      const table = totals[index];
      if (!table.has(speaker)) table.set(speaker, new Float64Array(6));
      const v = table.get(speaker);
      const loop = render(state, delay, periodic);
      const out = render(state, delay, model[delay]);
      for (let i = 0; i < BLOCK; i++) {
        const y = samples[t + delay * RATE / 1000 + i];
        v[0] += (out[i] - y) ** 2;
        v[1] += y * y;
        v[2] += out[i] ** 2;
        v[3] += y * out[i];
        v[5] += (loop[i] - y) ** 2;
        v[4] += (samples[t - BLOCK + i] - y) ** 2;
      }
    }
    n++;
  }
}
const round = x => +x.toFixed(5);
console.log({ steady, offered, windows: n, speakers: totals[0].size });
console.table(DELAYS.map((delay, index) => {
  const scores = [...totals[index].values()];
  const [error, target, output, cross, repeat, loop] = scores.reduce((sum, row) => sum.map((x, i) => x + row[i]), new Float64Array(6));
  return { delay, relativeMSE: round(error / target), repeatMSE: round(repeat / target), loopMSE: round(loop / target),
    correlation: round(cross / Math.sqrt(target * output)), beatsSilence: scores.filter(v => v[0] < v[1]).length };
}));
