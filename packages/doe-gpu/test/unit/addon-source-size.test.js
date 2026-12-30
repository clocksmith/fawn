// All native addon files follow runtime/c/STYLE.md.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const ADDON = new URL('../../../../runtime/bridge/webgpu-addon/', import.meta.url);
const MAX_LINES = 999;

const files = (await readdir(ADDON)).filter((name) => /\.(c|h)$/.test(name)).sort();
for (const file of files) {
  const source = await readFile(new URL(file, ADDON), 'utf8');
  const lines = source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
  assert(lines <= MAX_LINES, file + ' exceeds the 999 line limit');
}
console.log(`ok: ${files.length} addon sources within line limits`);
