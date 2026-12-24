#!/usr/bin/env node
// A failed creation reports one validation error, to an error scope or an
// uncapturederror listener, and returns an invalid object of the right class.
// Every later use of that object is itself a validation error, which is also
// how these checks tell that it is invalid: each use is first shown to be clean
// with a valid object. unobserved-errors.js covers creation nobody observes.
//
// Failures come from package validation and from the provider; each provider
// error is reported exactly once (the C runtime reports it, the Zig drop-in
// sometimes rejects without reporting, and the package then reports it).

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip, submitError } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('creation errors');
const {
  GPUBufferUsage,
  GPUCommandBuffer,
  GPUTextureUsage,
  GPUShaderStage,
  GPUValidationError,
} = globalThis;

const texture = device.createTexture({
  size: [4, 4],
  format: 'rgba8unorm',
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
});
const computeModule = device.createShaderModule({ code: '@compute @workgroup_size(1) fn main() {}' });
const renderModule = device.createShaderModule({
  code: '@vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0); }\n'
    + '@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }',
});
const sampledLayout = device.createBindGroupLayout({
  entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} }],
});

const sampledView = () => texture.createView();
const viewOfAnotherFormat = () => texture.createView({ format: 'r8unorm' });
const filteringLayout = device.createBindGroupLayout({
  entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} }],
});
const readWriteStorageLayout = (format) => device.createBindGroupLayout({
  entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, storageTexture: { format, access: 'read-write' } }],
});
const bindGroupOf = (layout, resource) => device.createBindGroup({ layout, entries: [{ binding: 0, resource }] });
const pipelineLayoutOf = (layout) => device.createPipelineLayout({ bindGroupLayouts: [layout] });
const computePipeline = (entryPoint, layout = 'auto') => device.createComputePipeline({
  layout, compute: { module: computeModule, entryPoint },
});
const renderPipeline = (extra) => device.createRenderPipeline({
  layout: 'auto', vertex: { module: renderModule, entryPoint: 'vs' }, ...extra,
});
// depthWriteEnabled is required for a format with a depth aspect only.
const depthPipeline = (format, extra) => renderPipeline({
  fragment: { module: renderModule, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
  depthStencil: { format, ...extra },
});
const encode = (record) => {
  const encoder = device.createCommandEncoder();
  record(encoder);
  return encoder.finish();
};
const copyTarget = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
const queryTarget = device.createBuffer({ size: 256, usage: GPUBufferUsage.QUERY_RESOLVE });
const { COPY_DST, COPY_SRC, MAP_READ } = GPUBufferUsage;

// Each case fails on both providers. The createView (provider) case is left to
// the provider; createBindGroup and createPipelineLayout also make the invalid
// object they then use, so each of them reports two errors in total. `use` is
// legal for the object `create` returns.
const failures = [
  { name: 'createBuffer', kind: 'GPUBuffer',
    fail: () => device.createBuffer({ size: 16, usage: MAP_READ | COPY_DST | COPY_SRC }),
    create: () => device.createBuffer({ size: 16, usage: COPY_DST | COPY_SRC }),
    use: (buffer) => encode((encoder) => encoder.copyBufferToBuffer(buffer, 0, copyTarget, 0, 16)) },
  { name: 'createTexture', kind: 'GPUTexture',
    fail: () => device.createTexture({
      size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING, sampleCount: 0,
    }),
    create: () => device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING }),
    use: (created) => created.createView() },
  { name: 'createView', kind: 'GPUTextureView',
    fail: viewOfAnotherFormat, create: sampledView, use: (view) => bindGroupOf(sampledLayout, view) },
  { name: 'createView (provider)', kind: 'GPUTextureView',
    fail: () => texture.createView({ baseMipLevel: 3 }), create: sampledView, use: (view) => bindGroupOf(sampledLayout, view) },
  { name: 'createSampler', kind: 'GPUSampler',
    fail: () => device.createSampler({ lodMinClamp: 5, lodMaxClamp: 1 }),
    create: () => device.createSampler(), use: (sampler) => bindGroupOf(filteringLayout, sampler) },
  { name: 'createBindGroupLayout', kind: 'GPUBindGroupLayout',
    fail: () => readWriteStorageLayout('rgba8unorm'), create: () => readWriteStorageLayout('r32uint'), use: pipelineLayoutOf },
  { name: 'createBindGroup', kind: 'GPUBindGroup', errors: 2,
    fail: () => bindGroupOf(sampledLayout, viewOfAnotherFormat()), create: () => bindGroupOf(sampledLayout, sampledView()),
    use: (group) => encode((encoder) => {
      const pass = encoder.beginComputePass();
      pass.setBindGroup(0, group);
      pass.end();
    }) },
  { name: 'createPipelineLayout', kind: 'GPUPipelineLayout', errors: 2,
    fail: () => pipelineLayoutOf(readWriteStorageLayout('rgba8unorm')), create: () => pipelineLayoutOf(sampledLayout),
    use: (layout) => computePipeline('main', layout) },
  { name: 'createComputePipeline', kind: 'GPUComputePipeline',
    fail: () => computePipeline('missing'), create: () => computePipeline('main'),
    use: (pipeline) => pipeline.getBindGroupLayout(0) },
  { name: 'createRenderPipeline', kind: 'GPURenderPipeline',
    fail: () => renderPipeline(), create: () => depthPipeline('stencil8'), use: (pipeline) => pipeline.getBindGroupLayout(0) },
  { name: 'createRenderPipeline depthWriteEnabled', kind: 'GPURenderPipeline',
    fail: () => depthPipeline('depth24plus'),
    create: () => depthPipeline('depth24plus', { depthWriteEnabled: true, depthCompare: 'less' }),
    use: (pipeline) => pipeline.getBindGroupLayout(0) },
  { name: 'createQuerySet', kind: 'GPUQuerySet',
    fail: () => device.createQuerySet({ type: 'occlusion', count: 5000 }),
    create: () => device.createQuerySet({ type: 'occlusion', count: 1 }),
    use: (querySet) => encode((encoder) => encoder.resolveQuerySet(querySet, 0, 1, queryTarget, 0)) },
  { name: 'createRenderBundleEncoder', kind: 'GPURenderBundleEncoder',
    fail: () => device.createRenderBundleEncoder({ colorFormats: [] }),
    create: () => device.createRenderBundleEncoder({ colorFormats: ['rgba8unorm'] }), use: (encoder) => encoder.finish() },
  { name: 'getBindGroupLayout', kind: 'GPUBindGroupLayout',
    fail: () => computePipeline('main').getBindGroupLayout(100), create: () => sampledLayout, use: pipelineLayoutOf },
];

async function scoped(action) {
  device.pushErrorScope('validation');
  let value;
  let thrown = null;
  try {
    value = action();
  } catch (error) {
    thrown = error;
  }
  return { value, thrown, error: await device.popErrorScope() };
}

for (const { name, kind, fail, create, use } of failures) {
  const valid = await scoped(() => use(create()));
  assert.equal(valid.thrown ?? valid.error, null, `${name}: using a valid object is clean: ${valid.error?.message}`);
  const { value, thrown, error } = await scoped(fail);
  assert.equal(thrown, null, `${name} must not throw inside a validation scope: ${thrown?.message}`);
  assert(error instanceof GPUValidationError, `${name} reports a GPUValidationError, got ${error}`);
  assert(error.message.length > 0, `${name} reports a message`);
  assert(value instanceof globalThis[kind], `${name} returns a ${kind}`);
  const used = await scoped(() => use(value));
  assert.equal(used.thrown, null, `${name}: using the invalid object must not throw: ${used.thrown?.message}`);
  assert(used.error instanceof GPUValidationError, `${name} returns an invalid object`);
}
console.log(`ok: ${failures.length} creators report one validation error and return an invalid object`);

// Every later use of an invalid object is a validation error.
async function invalidObject(action) {
  return (await scoped(action)).value;
}
const invalidView = await invalidObject(() => texture.createView({ format: 'r8unorm' }));
const invalidTexture = await invalidObject(() => device.createTexture({
  size: [4, 4], format: 'rgba8unorm', usage: 0,
}));
const invalidBuffer = await invalidObject(() => device.createBuffer({ size: 16, usage: 0 }));
const invalidPipeline = await invalidObject(() => device.createComputePipeline({
  layout: 'auto', compute: { module: computeModule, entryPoint: 'missing' },
}));
const invalidRenderPipeline = await invalidObject(() => device.createRenderPipeline({
  layout: 'auto', vertex: { module: renderModule, entryPoint: 'vs' },
}));
const invalidBundleEncoder = await invalidObject(() => device.createRenderBundleEncoder({ colorFormats: [] }));
const target = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });

const uses = [
  ['bind group with an invalid view', () => device.createBindGroup({
    layout: sampledLayout, entries: [{ binding: 0, resource: invalidView }],
  })],
  ['createView on an invalid texture', () => invalidTexture.createView()],
  ['writeBuffer to an invalid buffer', () => device.queue.writeBuffer(invalidBuffer, 0, new Uint32Array(4))],
  ['copy from an invalid buffer, at finish', () => {
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(invalidBuffer, 0, target, 0, 16);
    return encoder.finish();
  }],
  ['setPipeline with an invalid pipeline, at finish', () => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(invalidPipeline);
    pass.dispatchWorkgroups(1);
    pass.end();
    return encoder.finish();
  }],
  ['render pass with an invalid view, at finish', () => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: invalidView, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(invalidRenderPipeline);
    pass.draw(3);
    pass.end();
    return encoder.finish();
  }],
  ['finish of an invalid render bundle encoder', () => invalidBundleEncoder.finish()],
];
for (const [name, action] of uses) {
  const { value, thrown, error } = await scoped(action);
  assert.equal(thrown, null, `${name} must not throw inside a validation scope: ${thrown?.message}`);
  assert(error instanceof GPUValidationError, `${name} is a validation error, got ${error}`);
  if (value instanceof GPUCommandBuffer) {
    assert(await submitError(device, value) instanceof GPUValidationError, `${name} returns an invalid command buffer`);
  }
}
const invalidCommands = await invalidObject(() => {
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(invalidBuffer, 0, target, 0, 16);
  return encoder.finish();
});
const submitted = await scoped(() => device.queue.submit([invalidCommands]));
assert(submitted.error instanceof GPUValidationError, 'submitting an invalid command buffer is a validation error');
console.log(`ok: ${uses.length + 1} uses of invalid objects are validation errors`);

// Exactly once: with only an uncapturederror listener, each failed creation
// dispatches one event, including after asynchronous native deliveries.
const events = [];
const listener = (event) => events.push(event.error);
device.addEventListener('uncapturederror', listener);
for (const { name, fail, errors: expected = 1 } of failures) {
  const before = events.length;
  fail();
  await device.queue.onSubmittedWorkDone();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(events.length - before, expected, `${name} reports ${expected} uncaptured error(s), got ${events.length - before}`);
}
device.removeEventListener('uncapturederror', listener);
console.log('ok: each failed creation is reported exactly once');

// Async pipeline creation rejects with GPUPipelineError and reports nothing.
const asyncResult = await scoped(() => device.createComputePipelineAsync({
  layout: 'auto', compute: { module: computeModule, entryPoint: 'missing' },
}));
await assert.rejects(asyncResult.value, (error) => error.name === 'GPUPipelineError' && error.reason === 'validation');
assert.equal(asyncResult.error, null, 'async pipeline failures do not reach the error scope');
console.log('ok: async pipeline creation rejects with GPUPipelineError');

// Without a name, a module must have exactly one entry point for the stage.
// Entry points inside comments do not count.
const moduleOf = (code) => device.createShaderModule({ code });
const ENTRY = '@compute @workgroup_size(1) fn';
const unnamed = (module) => ({ layout: 'auto', compute: { module } });
const twoEntryPoints = unnamed(moduleOf(`${ENTRY} main() {} ${ENTRY} other() {}`));
const commented = unnamed(moduleOf(
  `// ${ENTRY} first() {}\n/* /* ${ENTRY} second() {} */ ${ENTRY} third() {} */ ${ENTRY} last() {}`,
));
const ambiguous = await scoped(() => device.createComputePipeline(twoEntryPoints));
assert.ok(ambiguous.error instanceof GPUValidationError, 'two entry points need a name');
await assert.rejects(device.createComputePipelineAsync(twoEntryPoints), { name: 'GPUPipelineError', reason: 'validation' });
const twoVertexEntryPoints = moduleOf(['a', 'b']
  .map((name) => `@vertex fn ${name}() -> @builtin(position) vec4f { return vec4f(0.0); }`).join('\n'));
const ambiguousVertex = await scoped(() => device.createRenderPipeline({
  layout: 'auto', vertex: { module: twoVertexEntryPoints }, depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
}));
assert.ok(ambiguousVertex.error instanceof GPUValidationError, 'two vertex entry points need a name');
assert.equal((await scoped(() => device.createComputePipeline(commented))).error, null);
await device.createComputePipelineAsync(commented);
console.log('ok: a module with several entry points for a stage needs a name');

// A valid texture that no GPU has the memory for: 8 TiB with these limits, 256 GiB with the default ones.
const { maxTextureDimension2D, maxTextureArrayLayers } = device.limits;
for (const filter of ['validation', 'internal', 'out-of-memory']) device.pushErrorScope(filter);
const huge = device.createTexture({
  size: [maxTextureDimension2D, maxTextureDimension2D, maxTextureArrayLayers], format: 'rgba32float', usage: GPUTextureUsage.COPY_DST,
});
const memoryError = await device.popErrorScope();
assert.ok(memoryError instanceof globalThis.GPUOutOfMemoryError, 'too large a texture is an out-of-memory error');
assert.equal(await device.popErrorScope(), null);
assert.equal(await device.popErrorScope(), null);
huge.destroy();
console.log('ok: a texture without memory for it is an out-of-memory error');

device.destroy();
