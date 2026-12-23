// Uniform buffers: array stride, sizes, read-only access and values on a device.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GPUBufferUsage as B, GPUShaderStage } from './gpu-constants.js';
import { deviceTest, validationError } from './tests/frontend-fixture.js';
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

deviceTest('public layout and buffer usage validation distinguish uniforms from storage', async device => {
  const module = device.createShaderModule({ code: uniformArray });
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module } });
  const storage = device.createBuffer({ size: 32, usage: B.STORAGE });
  const uniform = device.createBuffer({ size: 32, usage: B.UNIFORM });
  const small = device.createBuffer({ size: 28, usage: B.UNIFORM });
  const bind = buffer => () => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
    { binding: 0, resource: { buffer } }, { binding: 1, resource: { buffer: storage } },
  ] });
  for (const buffer of [storage, small]) assert.notEqual(await validationError(device, bind(buffer)), null);
  assert.equal(await validationError(device, bind(uniform)), null);
  for (const [type, minBindingSize, pass] of [
    ['uniform', 0, true],
    ['uniform', 32, true],
    ['uniform', 16, false],
    ['read-only-storage', 32, false],
  ]) {
    const group = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type, minBindingSize } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [group] });
    const result = device.createComputePipelineAsync({ layout, compute: { module } });
    if (pass) await result;
    else await assert.rejects(result, { name: 'GPUPipelineError', reason: 'validation' });
  }
});
