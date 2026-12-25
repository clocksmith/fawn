// docs/config-schema-enforcement.md: shipped code reads no environment variable that no guide names.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
const SHIPPED = ['packages/doe-gpu/bin', 'packages/doe-gpu/src', 'packages/doe-gpu/scripts', 'runtime/js', 'runtime/bridge', 'runtime/c/native/src', 'runtime/c/dropin-policy/src', 'runtime/c/runtime-cli/src'];
const IS_TEST = /(?:^|\/)tests?\/|\.test\.|\/test-/u;
// getenv("X"), process.env.X, environment.X, env['X'], and the host library table's variable: 'X'.
const READ = /(?:getenv\(\s*|\benv(?:ironment)?(?:\.|\[)|\bvariable:\s*)["']?((?:DOE|FAWN)_[A-Z0-9_]+)/gu;

const list = (...args) => execFileSync('git', ['ls-files', '-z', '--', ...args], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const variables = (source) => [...source.matchAll(READ)].map((match) => match[1]);

test('the search finds each way of reading a variable', () => {
  const source = `getenv("DOE_A"); process.env.DOE_B; environment.FAWN_C; env['DOE_D']; variable: 'DOE_E'`;
  assert.deepEqual(variables(source), ['DOE_A', 'DOE_B', 'FAWN_C', 'DOE_D', 'DOE_E']);
});

test('a guide names every environment variable that shipped code reads', () => {
  const sources = list(...SHIPPED).filter((path) => /\.(?:c|h|cc|cpp|m|mm|js)$/u.test(path) && !IS_TEST.test(path));
  assert.ok(sources.length > 200, `only ${sources.length} source files found`);
  const guides = list('*.md', ':!reports', ':!artifacts', ':!bench').map(read).join('\n');
  const named = new Set(guides.match(/\b(?:DOE|FAWN)_[A-Z0-9_]+/gu));
  const missing = {};
  for (const path of sources) for (const name of variables(read(path))) if (!named.has(name)) (missing[name] ??= new Set()).add(path);
  assert.deepEqual(Object.entries(missing).map(([name, paths]) => `${name}: ${[...paths].join(', ')}`), []);
});
