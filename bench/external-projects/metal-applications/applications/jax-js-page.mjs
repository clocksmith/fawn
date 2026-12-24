// Runs the script of a jax-js website page. The script itself is not edited: only
// imports that need the website's build are replaced, and what the page gets
// from Svelte and the browser is supplied as globals.

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const OPENING = '<script lang="ts">';

/** Imports the page at `route`; `exports` is added so that the harness can stop it and read its result. */
async function importPage(path, route, replaced, exports) {
  const page = readFileSync(path('jax-js/website/src/routes', route, '+page.svelte'), 'utf8');
  let script = page.slice(page.indexOf(OPENING) + OPENING.length, page.indexOf('</script>'));
  for (const [from, to] of [['import { onMount } from "svelte";', 'const { onMount } = globalThis.page;'], ...replaced]) {
    if (!script.includes(from)) throw new Error(`${route}: the page no longer contains ${from}`);
    script = script.replace(from, to);
  }
  const file = path(`${route}.generated.ts`);
  writeFileSync(file, `${script}\n${exports}\n`);
  return import(pathToFileURL(file).href);
}

export { importPage };
