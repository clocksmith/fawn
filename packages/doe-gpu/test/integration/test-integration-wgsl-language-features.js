#!/usr/bin/env node
// navigator.gpu.wgslLanguageFeatures is the provider instance's own report: it is
// the same object on every read, and a `requires` directive is accepted exactly
// for the advertised names and rejected for every other name WGSL defines.

import assert from 'node:assert/strict';
import { create, providerInfo } from '../../src/index.js';
import { WGSL_LANGUAGE_FEATURE_VALUES } from '../../src/vendor/webgpu/shared/capabilities.js';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

// In the WGSL specification (draft of 21 December 2026), but without a value in webgpu.h.
const NAMES_ONLY_IN_WGSL = Object.freeze(['fragment_depth', 'swizzle_assignment']);

const device = await requestNativeDeviceOrSkip('WGSL language features');
const gpu = create();
const advertised = gpu.wgslLanguageFeatures;
assert.equal(gpu.wgslLanguageFeatures, advertised, 'wgslLanguageFeatures is the same object on every read');
const defined = new Set([...WGSL_LANGUAGE_FEATURE_VALUES.map(([name]) => name), ...NAMES_ONLY_IN_WGSL]);
for (const name of advertised) assert.ok(defined.has(name), `${name} is a WGSL language feature`);

const body = '@group(0) @binding(0) var<storage, read_write> d: array<u32>;\n'
  + '@compute @workgroup_size(1) fn main() { d[0] = 1u; }';
async function accepted(name) {
  device.pushErrorScope('internal'); // a compiler that takes the directive but cannot build the pipeline
  device.pushErrorScope('validation');
  const module = device.createShaderModule({ code: `requires ${name};\n${body}` });
  try {
    device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  } catch {
    // A synchronous pipeline rejection is reported through the error scope.
  }
  const errors = [await device.popErrorScope(), await device.popErrorScope()];
  return errors.every(error => error === null);
}
for (const name of defined) {
  const result = await accepted(name);
  assert.equal(result, advertised.has(name), `requires ${name} is ${advertised.has(name) ? 'accepted' : 'rejected'}`);
}
console.log(`ok: ${providerInfo().libraryFlavor} advertises [${[...advertised].join(', ')}] and its compiler agrees`);
device.destroy();
