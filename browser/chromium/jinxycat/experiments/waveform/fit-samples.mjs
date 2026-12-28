import { writeFileSync } from 'node:fs';
import { DELAYS, BLOCK, PAST, RATE, DIM, history, basis } from './samples.mjs';
import { utterances } from './corpus.mjs';
import { solve } from './ridge.mjs';

const equations = DELAYS.map(() => Array.from({ length: DIM }, () => new Float64Array(DIM + 1)));
const speakers = new Set(), features = new Float64Array(DIM);
let n = 0;
for (const { speaker, samples } of utterances('train')) {
  speakers.add(speaker);
  for (let t = PAST; t + RATE / 2 + BLOCK <= samples.length; t += 2000) {
    const state = history(samples.subarray(t - PAST, t));
    for (const [index, delay] of DELAYS.entries()) {
      const rows = equations[index];
      for (let i = n % 8; i < BLOCK; i += 8) {
        const offset = delay * RATE / 1000 + i;
        basis(state, offset, features);
        const target = samples[t + offset];
        for (let r = 0; r < DIM; r++) {
          for (let c = 0; c < DIM; c++) rows[r][c] += features[r] * features[c];
          rows[r][DIM] += features[r] * target;
        }
      }
    }
    n++;
  }
}
const model = {};
for (const [i, delay] of DELAYS.entries()) {
  const rows = equations[i];
  solve(rows, rows[0][0] * 0.001);
  model[delay] = rows.map(row => +row[DIM].toFixed(7));
}
console.log({ speakers: speakers.size, windows: n });
writeFileSync(process.argv[2], JSON.stringify(model) + '\n');
