#!/usr/bin/env bun
// Under Bun the same choice selects C or JavaScript, a runtime that cannot
// start is an error, and the C library stays unopened on the JavaScript runtime.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { create, providerInfo } from '../../src/bun.js';

const info = providerInfo();
if (!info.loaded) {
  console.log(`webgpu runtime (bun): skipped (${info.loadError})`);
  process.exit(0);
}
const gpu = create();
assert.equal(typeof gpu.requestAdapter, 'function');
assert.equal(providerInfo().runtime, info.runtime, 'creating a GPU keeps the chosen runtime');
const other = info.runtime === 'js' ? 'c' : 'js';
assert.throws(() => create({ runtime: other }), error => error.code === 'DOE_RUNTIME_ALREADY_SELECTED');

const missing = '/missing/library';
const probe = `import('./src/bun.js').then(m => { try { m.create(); console.log('started'); }
  catch (error) { console.log(error.code ?? error.providerFailureReason); } })`;
for (const [runtime, expected] of [['c', 'runtime_library_unavailable'], ['js', 'DOE_RUNTIME_UNAVAILABLE'],
  ['zig', 'DOE_RUNTIME_UNKNOWN']]) {
  const child = spawnSync(process.execPath, ['-e', probe], {
    cwd: new URL('../..', import.meta.url).pathname,
    env: { ...process.env, DOE_WEBGPU_RUNTIME: runtime, DOE_WEBGPU_LIB: missing,
      DOE_JS_METAL_NODE_ABI: missing, DOE_JS_VULKAN_NODE_ABI: missing, DOE_JS_D3D12_NODE_ABI: missing },
    encoding: 'utf8',
  });
  assert.equal(child.stdout.trim(), expected, child.stderr);
}
console.log(`ok: Bun runs WebGPU on ${info.runtime} (${info.runtimeSelectionReason}) and starts no other runtime`);
