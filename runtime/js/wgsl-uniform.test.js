import assert from 'node:assert/strict';
import test from 'node:test';
import { createBufferDevice } from './buffer-device.js';
import { createComputeSurface } from './compute-device.js';
import { compileWGSL, validateWGSL } from './wgsl.js';
import { uniformArray } from './tests/wgsl-uniform-array.js';

test('uniform arrays keep their declared 16-byte stride and reject invalid sizes and writes', () => {
  const uniform = compileWGSL(uniformArray).bindings[0];
  assert.equal(uniform.minBindingSize, 32);
  assert.equal(uniform.bufferType, 'uniform');
  for (const invalid of [
    uniformArray.replace('const entries', 'override entries'),
    uniformArray.replace('vec3u, entries', 'vec2u, entries'),
    uniformArray.replace('let value = coefficients[i]', 'coefficients[i] = vec3u(1); let value = coefficients[i]'),
  ]) assert.throws(() => validateWGSL(invalid), { name: 'WGSLError' });
});

test('public layout and buffer usage validation distinguish uniforms from storage', async () => {
  const device = createBufferDevice({
    compileShader: compileWGSL, createComputePipeline: () => ({}), releaseComputePipeline() {},
    allocate: () => ({}), release() {}, close() {},
  }, createComputeSurface);
  try {
    const module = device.createShaderModule({ code: uniformArray });
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module } });
    const storage = device.createBuffer({ size: 32, usage: 128 });
    const uniform = device.createBuffer({ size: 32, usage: 64 });
    const small = device.createBuffer({ size: 28, usage: 64 });
    const bind = buffer => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer } }, { binding: 1, resource: { buffer: storage } },
    ] });
    for (const buffer of [storage, small]) {
      device.pushErrorScope('validation');
      bind(buffer);
      assert.equal((await device.popErrorScope())?.constructor.name, 'GPUValidationError');
    }
    device.pushErrorScope('validation');
    bind(uniform);
    assert.equal(await device.popErrorScope(), null);
    for (const [type, minBindingSize, pass] of [['uniform', 0, true], ['uniform', 32, true],
      ['uniform', 16, false], ['read-only-storage', 32, false]]) {
      const group = device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: 4, buffer: { type, minBindingSize } },
        { binding: 1, visibility: 4, buffer: { type: 'storage' } },
      ] });
      const layout = device.createPipelineLayout({ bindGroupLayouts: [group] });
      const result = device.createComputePipelineAsync({ layout, compute: { module } });
      if (pass) await result;
      else await assert.rejects(result, { name: 'GPUPipelineError', reason: 'validation' });
    }
  } finally { device.destroy(); }
});
