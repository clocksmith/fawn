#!/usr/bin/env node
// A render pipeline whose vertex or fragment entry point does not name an
// entry point of that stage in its module is invalid
// (https://gpuweb.github.io/gpuweb/#abstract-opdef-validating-gpuprogrammablestage):
// createRenderPipeline reports a validation error and createRenderPipelineAsync
// rejects with a GPUPipelineError whose reason is "validation".

import assert from 'node:assert/strict';
import { setupGlobals } from '../../src/index.js';

const target = {};
setupGlobals(target);
// A provider may offer its only adapter (lavapipe for the C runtime) as the fallback.
const adapter = await target.navigator.gpu.requestAdapter()
  ?? await target.navigator.gpu.requestAdapter({ forceFallbackAdapter: true });
if (!adapter) {
  console.log('render pipeline entry points: skipped (GPU adapter unavailable)');
  process.exit(0);
}
const device = await adapter.requestDevice();
const { GPUPipelineError, GPUValidationError } = target;
const vertex = device.createShaderModule({ code: '@vertex fn main() -> @builtin(position) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); }' });
const fragment = device.createShaderModule({ code: '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }' });
// WGSL names may hold letters beyond ASCII, and U+2028 ends a line comment.
const letters = device.createShaderModule({
  code: `// @vertex fn old() {}\u2028@vertex fn \u00e9t\u00e9() -> @builtin(position) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); }
    @fragment fn \u5024() -> @location(0) vec4f { return vec4f(1.0); }`,
});
const descriptor = (vertexEntry, fragmentEntry, module) => ({
  layout: 'auto',
  vertex: { module: module ?? vertex, entryPoint: vertexEntry },
  fragment: { module: module ?? fragment, entryPoint: fragmentEntry, targets: [{ format: 'rgba8unorm' }] },
});

for (const [label, vertexEntry, fragmentEntry, valid, module] of [
  ['existing entry points', 'main', 'main', true],
  ['entry points beyond ASCII', '\u00e9t\u00e9', '\u5024', true, letters],
  ['unnamed entry points beyond ASCII', undefined, undefined, true, letters],
  ['an entry point that only looks the same', 'e\u0301te\u0301', '\u5024', false, letters],
  ['a missing fragment entry point', 'main', 'does_not_exist', false],
  ['a missing vertex entry point', 'does_not_exist', 'main', false],
]) {
  device.pushErrorScope('validation');
  device.createRenderPipeline(descriptor(vertexEntry, fragmentEntry, module));
  const error = await device.popErrorScope();
  if (valid) assert.equal(error, null, `createRenderPipeline with ${label} is valid`);
  else assert(error instanceof GPUValidationError, `createRenderPipeline with ${label} is a validation error`);

  const result = await device.createRenderPipelineAsync(descriptor(vertexEntry, fragmentEntry, module)).then(
    () => null,
    (reason) => reason,
  );
  if (valid) {
    assert.equal(result, null, `createRenderPipelineAsync with ${label} resolves`);
  } else {
    assert(result instanceof GPUPipelineError, `createRenderPipelineAsync with ${label} rejects with GPUPipelineError`);
    assert.equal(result.reason, 'validation');
  }
}
// No text is a valid module that defines nothing.
device.pushErrorScope('validation');
device.createShaderModule({ code: '' });
assert.equal(await device.popErrorScope(), null, 'an empty shader module is valid');
console.log('ok: render pipelines reject entry points their modules do not define');
device.destroy();
