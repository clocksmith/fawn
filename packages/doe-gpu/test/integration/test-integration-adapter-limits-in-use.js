#!/usr/bin/env node
// What an adapter reports can be used, all of it: on a device that requires every adapter limit, shaders read as many
// bindings, dynamic buffers, vertex attributes and inter-stage variables as the limits allow, and get the right values.

import assert from 'node:assert/strict';
import { setupGlobals } from '../../src/index.js';
import { isSkippableNativeAvailabilityError } from './native-device-test-helper.js';

const NAME = 'adapter limits in use';
const range = count => Array.from({ length: count }, (_, i) => i);
const valueOf = i => (i * 37 + 11) % 251 + 1; // 1 to 251: fits one byte of a texel
/** Each term counts by its place, so two resources that change places change the sum. */
const weighted = terms => terms.map((term, i) => `${i + 1}u * ${term}`).join(' + ') || '0u';
const weightedValues = indices => indices.reduce((sum, value, i) => sum + (i + 1) * valueOf(value), 0);

async function openDevice() {
  try {
    setupGlobals();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    const requiredLimits = {};
    for (const name in adapter.limits) {
      if (typeof adapter.limits[name] === 'number') requiredLimits[name] = adapter.limits[name];
    }
    return await adapter.requestDevice({ requiredLimits });
  } catch (error) {
    if (isSkippableNativeAvailabilityError(error)) return null;
    throw error;
  }
}

const device = await openDevice();
if (!device) {
  console.log(`${NAME}: skipped (no native device)`);
  process.exit(0);
}
const { limits, queue } = device;
const B = globalThis.GPUBufferUsage, T = globalThis.GPUTextureUsage, S = globalThis.GPUShaderStage;

function bufferOf(words, usage) {
  const buffer = device.createBuffer({ size: words.length * 4, usage: usage | B.COPY_DST });
  queue.writeBuffer(buffer, 0, Uint32Array.from(words));
  return buffer;
}

async function read(source, size) {
  const target = device.createBuffer({ size, usage: B.MAP_READ | B.COPY_DST });
  const encoder = device.createCommandEncoder();
  if (source instanceof globalThis.GPUBuffer) encoder.copyBufferToBuffer(source, 0, target, 0, size);
  else encoder.copyTextureToBuffer(source, { buffer: target }, [1, 1, 1]);
  queue.submit([encoder.finish()]);
  await target.mapAsync(globalThis.GPUMapMode.READ);
  return [...new Uint32Array(target.getMappedRange())];
}

/** Draw one triangle over a single texel of `format` and return its words. */
async function draw(pipeline, format, words, set) {
  const target = device.createTexture({ size: [1, 1], format, usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
  });
  pass.setPipeline(pipeline);
  set(pass);
  pass.draw(3);
  pass.end();
  queue.submit([encoder.finish()]);
  return read({ texture: target }, words * 4);
}

const CORNER = 'vec4f(f32(i == 1u) * 4.0 - 1.0, f32(i == 2u) * 4.0 - 1.0, 0.0, 1.0)';

async function dynamicBuffers() {
  const step = 256;
  const uniforms = range(limits.maxDynamicUniformBuffersPerPipelineLayout);
  const inputs = range(limits.maxDynamicStorageBuffersPerPipelineLayout - 1); // the last one is the output
  const all = [...uniforms, ...inputs.map(i => uniforms.length + i)];
  const words = all.flatMap(i => [valueOf(i), ...Array(step / 4 - 1).fill(0)]);
  const source = bufferOf(words, B.UNIFORM | B.STORAGE);
  const output = bufferOf(Array(step / 2).fill(0), B.STORAGE | B.COPY_SRC);
  const buffer = type => ({ type, hasDynamicOffset: true });
  const layout = device.createBindGroupLayout({ entries: [...all, all.length].map(binding => ({
    binding, visibility: S.COMPUTE,
    buffer: buffer(binding < uniforms.length ? 'uniform' : binding < all.length ? 'read-only-storage' : 'storage'),
  })) });
  const declare = i => `@group(0) @binding(${i}) var<${i < uniforms.length ? 'uniform' : 'storage'}> b${i}: u32;`;
  const module = device.createShaderModule({ code: `${all.map(declare).join('\n')}
    @group(0) @binding(${all.length}) var<storage, read_write> total: u32;
    @compute @workgroup_size(1) fn main() { total = ${weighted(all.map(i => `b${i}`))}; }` });
  const pipeline = device.createComputePipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module },
  });
  const group = device.createBindGroup({ layout, entries: [
    ...all.map(binding => ({ binding, resource: { buffer: source, size: 4 } })),
    { binding: all.length, resource: { buffer: output, size: 4 } },
  ] });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group, [...all.map(i => i * step), step]);
  pass.dispatchWorkgroups(1);
  pass.end();
  queue.submit([encoder.finish()]);
  assert.equal((await read(output, step * 2))[step / 4], weightedValues(all));
  return `${uniforms.length} uniform and ${inputs.length + 1} storage buffers with dynamic offsets`;
}

async function largeUniformBuffer() {
  const bytes = Math.floor(Math.min(limits.maxUniformBufferBindingSize, 2 ** 20) / 16) * 16;
  const source = device.createBuffer({ size: bytes, usage: B.UNIFORM | B.COPY_DST });
  queue.writeBuffer(source, bytes - 16, Uint32Array.of(3, 5, 7, 9));
  const output = bufferOf([bytes / 16 - 1], B.STORAGE | B.COPY_SRC);
  const module = device.createShaderModule({ code: `
    @group(0) @binding(0) var<uniform> data: array<vec4u, ${bytes / 16}>;
    @group(0) @binding(1) var<storage, read_write> word: u32; // the index, then the result
    @compute @workgroup_size(1) fn main() { word = dot(data[word], vec4u(1000, 100, 10, 1)); }` });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
    { binding: 0, resource: { buffer: source } }, { binding: 1, resource: { buffer: output } }] }));
  pass.dispatchWorkgroups(1);
  pass.end();
  queue.submit([encoder.finish()]);
  assert.deepEqual(await read(output, 4), [3579]);
  return `a uniform buffer of ${bytes} bytes`;
}

/** Larger than the 256 MiB of WebGPU's default buffer, where the adapter allows it. */
async function largeStorageBuffer() {
  const words = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize, 300 * 2 ** 20) / 4;
  const buffer = device.createBuffer({ size: words * 4, usage: B.STORAGE | B.COPY_DST | B.COPY_SRC });
  queue.writeBuffer(buffer, (words - 2) * 4, Uint32Array.of(1234, 0));
  const module = device.createShaderModule({ code: `
    @group(0) @binding(0) var<storage, read_write> data: array<u32>;
    @compute @workgroup_size(1) fn main() { data[arrayLength(&data) - 1u] = data[${words - 2}] + arrayLength(&data); }` });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(1);
  pass.end();
  const last = device.createBuffer({ size: 4, usage: B.COPY_DST | B.COPY_SRC });
  encoder.copyBufferToBuffer(buffer, (words - 1) * 4, last, 0, 4);
  queue.submit([encoder.finish()]);
  assert.deepEqual(await read(last, 4), [1234 + words]);
  buffer.destroy();
  return `a storage buffer of ${words * 4} bytes`;
}

async function vertexInputsAndInterStage() {
  const attributes = range(limits.maxVertexAttributes), variables = range(limits.maxInterStageShaderVariables);
  const stride = limits.maxVertexBufferArrayStride, first = stride - 4 * attributes.length; // up to the last byte
  const vertices = device.createBuffer({ size: stride * 3, usage: B.VERTEX | B.COPY_DST });
  for (const vertex of range(3)) {
    queue.writeBuffer(vertices, vertex * stride + first, Uint32Array.from(attributes, valueOf));
  }
  const inputs = attributes.map(i => `@location(${i}) a${i}: u32`).join(', ');
  const module = device.createShaderModule({ code: `
    struct Between { ${variables.map(i => `@location(${i}) @interpolate(flat, either) v${i}: vec4u`).join(', ')} }
    struct Out { @builtin(position) position: vec4f, ${
      variables.map(i => `@location(${i}) @interpolate(flat, either) v${i}: vec4u`).join(', ')} }
    @vertex fn vs(@builtin(vertex_index) i: u32, ${inputs}) -> Out {
      var out: Out;
      out.position = ${CORNER};
      let sum = ${weighted(attributes.map(i => `a${i}`))};
      ${variables.map(i => `out.v${i} = vec4u(${valueOf(i)}u, 0u, 0u, sum);`).join('\n')}
      return out;
    }
    @fragment fn fs(in: Between) -> @location(0) vec2u {
      return vec2u(${weighted(variables.map(i => `in.v${i}.x`))}, in.v${variables.length - 1}.w);
    }` });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, buffers: [{ arrayStride: stride,
      attributes: attributes.map(i => ({ shaderLocation: i, offset: first + i * 4, format: 'uint32' })) }] },
    fragment: { module, targets: [{ format: 'rg32uint' }] },
  });
  const texel = await draw(pipeline, 'rg32uint', 2, pass => pass.setVertexBuffer(0, vertices));
  assert.deepEqual(texel, [weightedValues(variables), weightedValues(attributes)]);
  return `${attributes.length} vertex attributes ${stride} bytes apart, ${variables.length} inter-stage variables`;
}

/** Color attachments of 16 bytes for each sample, as many as fit. */
async function colorAttachments() {
  const count = Math.min(limits.maxColorAttachments, Math.floor(limits.maxColorAttachmentBytesPerSample / 16)), format = 'rgba32uint';
  const targets = range(count).map(() => device.createTexture({ size: [1, 1], format, usage: T.RENDER_ATTACHMENT | T.COPY_SRC }));
  const texelOf = i => range(4).map(channel => valueOf(i * 4 + channel));
  const module = device.createShaderModule({ code: `
    struct Out { ${range(count).map(i => `@location(${i}) c${i}: vec4u`).join(', ')} }
    @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return ${CORNER}; }
    @fragment fn fs() -> Out { return Out(${range(count).map(i => `vec4u(${texelOf(i).join('u, ')}u)`).join(', ')}); }` });
  const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: targets.map(() => ({ format })) } });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: targets.map(target => ({ view: target.createView(), loadOp: 'clear', storeOp: 'store' })),
  });
  pass.setPipeline(pipeline);
  pass.draw(3);
  pass.end();
  queue.submit([encoder.finish()]);
  for (const [i, texture] of targets.entries()) assert.deepEqual(await read({ texture }, 16), texelOf(i), `attachment ${i}`);
  return `${count} color attachments of 16 bytes`;
}

/** Every resource that one stage may bind, in two groups of its own. */
function fullStage(stage, firstGroup) {
  const buffers = [], others = [], declarations = [], terms = [];
  const add = (list, group, declare, resource, term) => {
    const name = `${stage}_${terms.length}`, at = `@group(${group}) @binding(${list.length})`;
    declarations.push(`${at} ${declare(name)}`);
    list.push({ binding: list.length, resource });
    if (term) terms.push(term(name));
  };
  const value = () => valueOf(terms.length);
  const texel = (format, usage, bytes) => {
    const texture = device.createTexture({ size: [1, 1], format, usage: usage | T.COPY_DST });
    queue.writeTexture({ texture }, bytes, {}, [1, 1]);
    return texture.createView();
  };
  for (const _ of range(limits.maxUniformBuffersPerShaderStage)) {
    add(buffers, firstGroup, name => `var<uniform> ${name}: u32;`, { buffer: bufferOf([value()], B.UNIFORM) }, name => name);
  }
  for (const _ of range(limits.maxStorageBuffersPerShaderStage)) {
    add(buffers, firstGroup, name => `var<storage> ${name}: u32;`, { buffer: bufferOf([value()], B.STORAGE) }, name => name);
  }
  for (const _ of range(limits.maxStorageTexturesPerShaderStage)) {
    add(others, firstGroup + 1, name => `var ${name}: texture_storage_2d<r32uint, read>;`,
      texel('r32uint', T.STORAGE_BINDING, Uint32Array.of(value())), name => `textureLoad(${name}, vec2u()).x`);
  }
  const samplers = range(limits.maxSamplersPerShaderStage);
  for (const i of samplers) {
    declarations.push(`@group(${firstGroup + 1}) @binding(${others.length}) var ${stage}_s${i}: sampler;`);
    others.push({ binding: others.length, resource: device.createSampler() });
  }
  for (const i of range(limits.maxSampledTexturesPerShaderStage)) {
    add(others, firstGroup + 1, name => `var ${name}: texture_2d<f32>;`,
      texel('rgba8unorm', T.TEXTURE_BINDING, Uint8Array.of(value(), 0, 0, 0)),
      name => `u32(round(255.0 * textureSampleLevel(${name}, ${stage}_s${i % samplers.length}, vec2f(0.5), 0.0).x))`);
  }
  return { declarations, terms, groups: [[firstGroup, buffers], [firstGroup + 1, others]],
    count: buffers.length + others.length };
}

async function everyBindingOfTwoStages() {
  const vertex = fullStage('v', 0), fragment = fullStage('f', 2);
  const module = device.createShaderModule({ code: `${[...vertex.declarations, ...fragment.declarations].join('\n')}
    struct Out { @builtin(position) position: vec4f, @location(0) @interpolate(flat, either) sum: u32 }
    @vertex fn vs(@builtin(vertex_index) i: u32) -> Out { return Out(${CORNER}, ${weighted(vertex.terms)}); }
    @fragment fn fs(in: Out) -> @location(0) vec2u { return vec2u(in.sum, ${weighted(fragment.terms)}); }` });
  const pipeline = device.createRenderPipeline({
    layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: 'rg32uint' }] },
  });
  const texel = await draw(pipeline, 'rg32uint', 2, pass => {
    for (const [index, entries] of [...vertex.groups, ...fragment.groups]) {
      pass.setBindGroup(index, device.createBindGroup({ layout: pipeline.getBindGroupLayout(index), entries }));
    }
  });
  assert.deepEqual(texel, [vertex, fragment].map(({ terms }) => weightedValues(terms.map((_, i) => i))));
  return `${vertex.count + fragment.count} bindings in one render pipeline`;
}

async function deepTexture() {
  const depth = limits.maxTextureDimension3D;
  const texture = device.createTexture({ size: [1, 1, depth], dimension: '3d', format: 'r32uint', usage: T.COPY_SRC | T.COPY_DST });
  queue.writeTexture({ texture, origin: [0, 0, depth - 1] }, Uint32Array.of(77), {}, [1, 1, 1]);
  assert.deepEqual(await read({ texture, origin: [0, 0, depth - 1] }, 4), [77]);
  return `a 3D texture ${depth} deep`;
}

for (const check of [
  dynamicBuffers, largeUniformBuffer, largeStorageBuffer, vertexInputsAndInterStage, colorAttachments, everyBindingOfTwoStages,
  deepTexture,
]) {
  for (const filter of ['validation', 'internal', 'out-of-memory']) device.pushErrorScope(filter);
  const result = await check().catch(error => error);
  const errors = [];
  for (const _ of range(3)) errors.push(await device.popErrorScope());
  assert.deepEqual(errors.filter(error => error).map(({ message }) => message), [], check.name);
  if (result instanceof Error) throw result;
  console.log(`ok: ${result}`);
}
device.destroy();
