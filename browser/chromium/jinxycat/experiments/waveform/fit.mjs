// Accumulate normal equations in one pass. Only the fitted coefficients leave the training process.
import { solve } from './ridge.mjs';
import { writeFileSync } from 'node:fs';
import { analyze, logBands, spectrum, RATE, SIZE, HISTORY, BANDS, LEADS } from './forecast.mjs';
import { utterances } from './corpus.mjs';

const inputs = 1 + 4 * BANDS, cols = inputs + LEADS.length * BANDS;
const rows = Array.from({ length: inputs }, () => new Float64Array(cols));
const speakers = new Set();
let n = 0;
for (const { speaker, samples } of utterances('train')) {
  speakers.add(speaker);
  for (let t = HISTORY; t + RATE / 2 + SIZE <= samples.length; t += 2000) {
    const { features } = analyze(samples, t);
    const y = LEADS.flatMap(ms => [...logBands(spectrum(samples, t + ms * RATE / 1000 + SIZE).power)]);
    const xy = Float64Array.of(...features, ...y);
    for (let i = 0; i < inputs; i++) {
      const row = rows[i];
      for (let j = 0; j < cols; j++) row[j] += features[i] * xy[j];
    }
    n++;
  }
}
if (!n) throw Error('Empty training set');
solve(rows, n * 0.01, 1);
const model = Object.fromEntries(LEADS.map((lead, i) => [lead,
  Array.from({ length: BANDS }, (_, b) => rows.map(row => +row[inputs + i * BANDS + b].toFixed(6))),
]));
console.log({ speakers: speakers.size, windows: n });
writeFileSync(process.argv[2], JSON.stringify(model) + '\n');
