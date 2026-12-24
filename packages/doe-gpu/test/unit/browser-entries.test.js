import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A browser cannot resolve a bare name or a node: module, so one such import keeps the whole entry from loading.
const STATIC_IMPORT = /^\s*(?:import|export)\s(?:[^'"`;]*?from\s*)?['"]([^'"]+)['"]/gmu;
const packageRoot = new URL('../../', import.meta.url);
const { exports: entries } = JSON.parse(readFileSync(new URL('package.json', packageRoot), 'utf8'));

function loadedFiles(entry) {
  const seen = new Set([entry.href]);
  for (const file of seen) {
    for (const [, name] of readFileSync(new URL(file), 'utf8').matchAll(STATIC_IMPORT)) {
      assert.match(name, /^\.{1,2}\//u, `${fileURLToPath(file)} imports ${name}, which a browser cannot load`);
      seen.add(new URL(name, file).href);
    }
  }
  return seen.size;
}

const browserEntries = Object.keys(entries).filter((name) => name.includes('browser'));
assert.ok(browserEntries.includes('./browser'));
for (const name of browserEntries) {
  console.log(`ok: ${name} loads ${loadedFiles(new URL(entries[name].default, packageRoot))} files, none of them for Node only`);
}
