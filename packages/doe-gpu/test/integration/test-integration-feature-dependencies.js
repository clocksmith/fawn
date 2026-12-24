#!/usr/bin/env node
// Some features require others. An adapter offers a feature only together with
// those, and a device created with it has them too, although nobody asked:
// https://gpuweb.github.io/gpuweb/#feature-dependencies

import assert from 'node:assert/strict';
import { providerInfo, setupGlobals } from '../../src/index.js';

setupGlobals();
const { TEXTURE_BINDING, RENDER_ATTACHMENT } = GPUTextureUsage;
const CORE = 'core-features-and-limits';
const cases = [
  { feature: 'depth-clip-control', implied: [] },
  { feature: 'texture-compression-bc-sliced-3d', implied: ['texture-compression-bc'],
    texture: { format: 'bc1-rgba-unorm', dimension: '3d', usage: TEXTURE_BINDING } },
  { feature: 'texture-compression-astc-sliced-3d', implied: ['texture-compression-astc'],
    texture: { format: 'astc-4x4-unorm', dimension: '3d', usage: TEXTURE_BINDING } },
  { feature: 'texture-formats-tier1', implied: ['rg11b10ufloat-renderable'],
    texture: { format: 'rg11b10ufloat', usage: RENDER_ATTACHMENT } },
  { feature: 'texture-formats-tier2', implied: ['texture-formats-tier1', 'rg11b10ufloat-renderable'],
    texture: { format: 'rg11b10ufloat', usage: RENDER_ATTACHMENT } },
  { feature: 'subgroup-size-control', implied: ['subgroups'] },
];

const checked = [];
for (const { feature, implied, texture } of cases) {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    console.log('feature dependencies: skipped (no adapter)');
    process.exit(0);
  }
  if (!adapter.features.has(feature)) continue;
  for (const name of implied) assert.ok(adapter.features.has(name), `${feature} is offered without ${name}`);
  const device = await adapter.requestDevice({ requiredFeatures: [feature] });
  const expected = [feature, ...implied, ...(adapter.features.has(CORE) ? [CORE] : [])];
  assert.deepEqual([...device.features].sort(), expected.sort(), `the features of a device with ${feature}`);
  if (texture) {
    device.pushErrorScope('validation');
    device.createTexture({ size: [4, 4, texture.dimension ? 2 : 1], ...texture }).destroy();
    assert.equal(await device.popErrorScope(), null, `${feature}: a ${texture.format} texture is created`);
  }
  device.destroy();
  assert.ok(device.features.has(feature), 'a destroyed device still lists its features');
  checked.push(feature);
}
console.log(`ok: devices have the features that others require (${providerInfo().libraryFlavor ?? 'provider'}: ${checked.join(', ') || 'none offered'})`);
