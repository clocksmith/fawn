// The package and its native addon are built and published apart. This keeps both sides of their interface together.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const caller = read('../../src/vendor/webgpu/index.js');
const addon = read('../../../../runtime/bridge/webgpu-addon/doe_napi_init.c');

test('the package and the addon name the same interface', () => {
  const [, wanted] = /^const ADDON_INTERFACE = (\d+);$/m.exec(caller);
  const [, offered] = /^#define DOE_ADDON_INTERFACE (\d+)$/m.exec(addon);
  assert.equal(offered, wanted);
});

test('the addon exports every function that the package calls', () => {
  const exported = new Set(Array.from(addon.matchAll(/EXPORT_FN\("(\w+)"/g), ([, name]) => name));
  const called = new Set(Array.from(caller.matchAll(/\baddon\.(\w+)\(/g), ([, name]) => name));
  assert(called.size > 100, `${called.size} calls found`);
  assert.deepEqual([...called].filter((name) => !exported.has(name)), []);
});
