// The Bun FFI backend marshals WGPULimits manually, so its field table must
// be the sole offset owner and match sizeof/offsetof from webgpu.h.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const REPO_ROOT = resolve(PACKAGE_ROOT, '../..');
const BUN_FFI = join(PACKAGE_ROOT, 'src/vendor/webgpu/bun-ffi.js');
const HEADER = resolve(REPO_ROOT, 'runtime/vendor/webgpu-headers/webgpu.h');

const source = readFileSync(BUN_FFI, 'utf8');
assert.equal(/\bLIMIT_U32_FIELDS\b/.test(source), false, 'LIMIT_U32_FIELDS duplicate must not exist');
assert.equal(/\bLIMIT_U64_FIELDS\b/.test(source), false, 'LIMIT_U64_FIELDS duplicate must not exist');

const sizeMatch = /const WGPU_LIMITS_SIZE = (\d+);/.exec(source);
assert.ok(sizeMatch, 'bun-ffi.js defines WGPU_LIMITS_SIZE');
const declaredSize = Number(sizeMatch[1]);

const tableMatch = /const WGPU_LIMIT_FIELDS = Object\.freeze\(\[([\s\S]*?)\]\);/.exec(source);
assert.ok(tableMatch, 'bun-ffi.js defines WGPU_LIMIT_FIELDS');
const fields = [...tableMatch[1].matchAll(/\["([^"]+)",\s*(\d+),\s*"(u32|u64)"\]/g)]
  .map(([, name, offset, kind]) => ({ name, offset: Number(offset), kind }));
assert.ok(fields.length > 0, 'WGPU_LIMIT_FIELDS is non-empty');

const lines = [
  '#include <stdio.h>',
  '#include <stddef.h>',
  `#include ${JSON.stringify(HEADER)}`,
  'int main(void) {',
  '  printf("sizeof=%zu\\n", sizeof(WGPULimits));',
  ...fields.map(({ name }) =>
    `  printf("${name}=%zu:%zu\\n", offsetof(WGPULimits, ${name}), sizeof(((WGPULimits*)0)->${name}));`),
  '  return 0;',
  '}',
].join('\n');

const dir = mkdtempSync(join(tmpdir(), 'doe-bun-limits-'));
try {
  const exe = join(dir, process.platform === 'win32' ? 'limits-probe.exe' : 'limits-probe');
  const cc = process.env.CC || 'cc';
  execFileSync(cc, ['-std=c11', `-I${REPO_ROOT}`, '-x', 'c', '-', '-o', exe], {
    input: lines,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const output = execFileSync(exe, { encoding: 'utf8' }).trim().split(/\r?\n/u);
  const actual = new Map(output.map((line) => line.split('=')));
  assert.equal(declaredSize, Number(actual.get('sizeof')), 'WGPU_LIMITS_SIZE must match sizeof(WGPULimits)');
  for (const field of fields) {
    const [offset, width] = actual.get(field.name).split(':').map(Number);
    assert.equal(field.offset, offset, `${field.name} offset must match webgpu.h`);
    assert.equal(field.kind === 'u64' ? 8 : 4, width, `${field.name} width must match webgpu.h`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`ok: bun-ffi WGPULimits layout (${fields.length} fields) matches webgpu.h`);
