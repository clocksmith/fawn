// Mechanical rules from STYLE.md: kebab-case .js sources, no .mjs/.cjs except
// fixtures that run outside this package, no CommonJS require outside the
// native addon loader, no TODO/FIXME, and test file naming per directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
// ESM cannot import a .node addon, and create() is synchronous, so the module of
// the runtime it starts cannot come from import(). These loaders use createRequire.
const REQUIRE_ALLOWED = new Set(['src/vendor/webgpu/index.js', 'src/js-runtime.js', 'src/bun.js']);
// These only ask createRequire where a package or library lives; they load nothing.
const RESOLVE_ALLOWED = new Set(['src/vendor/webgpu/platform-package.js', 'src/node-webgpu-process-cli.js']);
const RESOLVE_FORMS = /\bconst require = createRequire\(import\.meta\.url\);|\bcreateRequire\((?:[^()]|\([^()]*\))*\)\.resolve\(|\bimport \{ createRequire \} from 'node:module';/g;
const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g, '$1');
function loadsWithCreateRequire(path, source) {
  if (REQUIRE_ALLOWED.has(path)) return false;
  const code = withoutComments(source);
  return /\bcreateRequire\b/.test(RESOLVE_ALLOWED.has(path) ? code.replace(RESOLVE_FORMS, '') : code);
}
const [resolver] = RESOLVE_ALLOWED;
for (const [path, source, expected] of [
  ['src/a.js', "createRequire(import.meta.url)('x');", true],
  ['src/a.js', "import { createRequire as make } from 'node:module';", true],
  ['src/a.js', '// createRequire is not used here', false],
  [resolver, "const load = createRequire(import.meta.url); load('x');", true],
  [resolver, "createRequire(import.meta.url)('x');", true],
  [resolver, "createRequire(import.meta.url).resolve('x');", false],
]) assert.equal(loadsWithCreateRequire(path, source), expected, `${path}: ${source}`);
const TEST_NAMES = [
  [/^test\/unit\//, /^[a-z0-9]+(-[a-z0-9]+)*\.test\.js$/],
  [/^test\/(smoke|integration)\//, /^(test-[a-z0-9]+(-[a-z0-9]+)*|run-integration|[a-z0-9]+(-[a-z0-9]+)*-helper|first-kernel-receipt-test)\.js$/],
];

const files = [
  ...new Set(
    execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'test', 'scripts'], {
      cwd: PACKAGE_ROOT, encoding: 'utf8',
    }).split('\n'),
  ),
].filter((path) => /\.(m|c)?js$/.test(path) && existsSync(join(PACKAGE_ROOT, path))).sort();
const failures = [];
for (const path of files) {
  const name = path.split('/').pop();
  // Fixtures run from scratch directories outside this package keep .mjs.
  if (!path.startsWith('test/fixtures/') && /\.(m|c)js$/.test(name)) failures.push(`${path}: use .js (ESM is declared in package.json)`);
  if (path.startsWith('src/') && !/^[a-z0-9]+(-[a-z0-9]+)*\.js$/.test(name)) failures.push(`${path}: source files are kebab-case.js`);
  for (const [directory, pattern] of TEST_NAMES) {
    if (directory.test(path) && !path.slice(path.lastIndexOf('/') + 1).match(pattern)) {
      failures.push(`${path}: test file name does not follow STYLE.md#file-naming`);
    }
  }
  const source = readFileSync(join(PACKAGE_ROOT, path), 'utf8');
  if (/\bTODO\b|\bFIXME\b/.test(source) && path !== 'test/unit/js-style.test.js') {
    failures.push(`${path}: no TODO/FIXME; put an open blocker on its page under docs/status/`);
  }
  if (path.startsWith('src/') && /\brequire\(/.test(source) && !REQUIRE_ALLOWED.has(path)) {
    failures.push(`${path}: no CommonJS require() in package sources`);
  }
  if (path.startsWith('src/') && loadsWithCreateRequire(path, source)) {
    failures.push(`${path}: no createRequire() loading in package sources`);
  }
}
// An entry that lost its exports still imports without an error.
const { exports: entries } = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'));
for (const [entry, target] of Object.entries(entries)) {
  const path = target.default ?? target;
  if (String(path).endsWith('.js') && !/^export\b/m.test(readFileSync(join(PACKAGE_ROOT, path), 'utf8'))) {
    failures.push(`${path}: the package entry "${entry}" exports nothing`);
  }
}
assert.deepEqual(failures, [], `JavaScript style violations:\n${failures.join('\n')}`);
console.log(`ok: ${files.length} package JavaScript files follow the mechanical style rules`);
