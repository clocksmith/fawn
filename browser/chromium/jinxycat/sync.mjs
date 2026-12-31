// Copies the shared engines and/or waveform compare module to Jinxycat's own page in Simulatte.
// Usage: node jinxycat/sync.mjs [--check] [--part engine|waveform|all] [Simulatte folder]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const rawArgs = process.argv.slice(2);
let check = false;
let part = 'all';
let simulatte = null;
for (let i = 0; i < rawArgs.length; i++) {
  const a = rawArgs[i];
  if (a === '--check') check = true;
  else if (a === '--part') part = rawArgs[++i] ?? 'all';
  else if (a === 'engine' || a === 'waveform' || a === 'all') part = a;
  else simulatte = a;
}
simulatte ??= path.resolve(import.meta.dirname, '../../../../simulatte');

const PARTS = {
  engine: [
    ['unison.mjs', 'unison.mjs'],
    ['live.mjs', 'live.mjs'],
  ],
  waveform: [
    ['experiments/waveform/compare.mjs', 'waveform/compare.mjs'],
    ['experiments/waveform/capture.mjs', 'waveform/capture.mjs'],
    ['experiments/waveform/timing.mjs', 'waveform/timing.mjs'],
    ['experiments/waveform/samples.mjs', 'waveform/samples.mjs'],
    ['experiments/waveform/samples.json', 'waveform/samples.json'],
  ],
};
const FILES = part === 'all' ? [...PARTS.engine, ...PARTS.waveform] : PARTS[part];
if (!FILES) throw Error(`Unknown part: ${part} (expected engine, waveform, or all)`);

for (const [srcRel, dstRel] of FILES) {
  const src = path.join(import.meta.dirname, srcRel);
  const target = path.join(simulatte, 'public/jinxycat', dstRel);
  const ours = await readFile(src);
  let theirs = null;
  try { theirs = await readFile(target); } catch {}
  if (theirs && ours.equals(theirs)) continue;
  if (check) throw Error(`${target} differs from the library.`);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, ours);
  console.log(`Updated ${target}`);
}
if (check) console.log(`Jinxycat's page matches Fawn (${part}).`);
