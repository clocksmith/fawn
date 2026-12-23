// Copies the engine to Jinxycat's own page in the Simulatte checkout, which cannot load files from here.
// Usage: node jinxycat/sync.mjs [--check] [Simulatte folder]
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const args = process.argv.slice(2), check = args.includes('--check');
const simulatte = args.find(each => each !== '--check') ?? path.resolve(import.meta.dirname, '../../../../simulatte');
const target = path.join(simulatte, 'public/jinxycat/unison.mjs');
const [ours, theirs] = await Promise.all([path.join(import.meta.dirname, 'unison.mjs'), target].map(file => readFile(file)));
if (ours.equals(theirs)) console.log('Jinxycat\'s page has this engine.');
else if (check) throw Error(`${target} differs from the library.`);
else { await writeFile(target, ours); console.log(`Updated ${target}`); }
