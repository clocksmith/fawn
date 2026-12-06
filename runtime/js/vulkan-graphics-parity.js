// Graphics, binding and texture-subresource parity on a deliberately selected Vulkan adapter.
// The JavaScript arm drives the JS Vulkan driver with prebuilt SPIR-V; the Doe C control runs
// the same workload through its WebGPU API and WGSL compiler. Both are compared byte-for-byte
// with an independent CPU oracle, including untouched row padding.
//   node vulkan-graphics-parity.js software|hardware|c-vulkan-software|c-vulkan-hardware
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { WGSL, flatFragment, flatVertex, sceneFragment, sceneVertex, storageCompute } from './vulkan-spirv-parity.js';

const mode = (globalThis.Deno ? Deno.args : process.argv.slice(2))[0];
assert.ok(['software', 'hardware', 'c-vulkan-software', 'c-vulkan-hardware'].includes(mode), 'select an adapter mode');
const PITCH = 256, SENTINEL = 0xb7;
const OUT = { scene: 0, msaa: 2048, layer: 4096, mip0: 5120, storage: 7168, size: 9216 };
const USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 0x10, VERTEX: 0x20, UNIFORM: 0x40, STORAGE: 0x80, INDIRECT: 0x100 };
const TEX = { COPY_SRC: 1, COPY_DST: 2, BINDING: 4, STORAGE: 8, RENDER: 16 };

// Scene data -------------------------------------------------------------------------------
const ndc = (px, py, size = 8) => [px / (size / 2) - 1, 1 - py / (size / 2)];
const quad = ([x0, y0, x1, y1]) => [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]; // TL, TR, BL, BR
const COLORS = { q1: [200, 0, 0, 255], q2: [0, 160, 0, 255], q3: [0, 0, 240, 255], back: [255, 255, 255, 255] };
const CLEAR = [16, 32, 48, 255], BIAS = [8, 4, 2, 0], SHIFT = [1, 1];
function sceneVertices() {
  const rows = [];
  const add = (points, z, color) => { for (const [x, y] of points) rows.push([...ndc(x, y), z, color]); };
  add(quad([0, 0, 5, 4]), 0.5, COLORS.q1);
  const [tl, tr, bl, br] = quad([2, 2, 7, 7]);
  add([tl, bl, tr, tr, bl, br], 0.25, COLORS.q2);
  add(quad([4, 0, 8, 3]), 0.75, COLORS.q3);
  add([[0, 0], [8, 0], [0, 8]], 0.1, COLORS.back); // clockwise on screen, culled as a back face
  const bytes = new ArrayBuffer(rows.length * 16), view = new DataView(bytes);
  rows.forEach(([x, y, z, color], i) => {
    [x, y, z].forEach((value, j) => view.setFloat32(i * 16 + j * 4, value, true));
    color.forEach((value, j) => view.setUint8(i * 16 + 12 + j, value));
  });
  return new Uint8Array(bytes);
}
const INDICES = new Uint8Array(Uint16Array.of(0, 2, 1, 1, 2, 3, 0, 2, 1, 1, 2, 3, 0, 1, 2, 0).buffer);
const INSTANCES = new Uint8Array(Float32Array.of(0, 0, 0, 0, -5 / 4, -4 / 4).buffer);
function uniformBytes() {
  const words = new Float32Array(128);
  words.set([9, 9, 0, 0], 0); // decoy before the bound offset
  words.set([SHIFT[0] / 4, -SHIFT[1] / 4, 0, 0], 64);
  return new Uint8Array(words.buffer);
}
const biasBytes = () => new Uint8Array(Float32Array.from(BIAS, n => n / 255).buffer);
const texel = (x, y) => [3 * x, 5 * y, 2 * (x + y), 0];
function sampledBytes() {
  const bytes = new Uint8Array(PITCH * 8);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bytes.set(texel(x, y), y * PITCH + x * 4);
  return bytes;
}
const MSAA_COLOR = [200, 100, 40, 252]; // multiples of four resolve exactly
const TRIANGLE = [[5 / 16, 11 / 16], [7 + 9 / 16, 2 + 3 / 16], [2 + 7 / 16, 7 + 13 / 16]];
function flatVertices(points, color, size) {
  const bytes = new ArrayBuffer(points.length * 12), view = new DataView(bytes);
  points.forEach(([x, y], i) => {
    ndc(x, y, size).forEach((value, j) => view.setFloat32(i * 12 + j * 4, value, true));
    color.forEach((value, j) => view.setUint8(i * 12 + 8 + j, value));
  });
  return new Uint8Array(bytes);
}
const triangleBytes = () => flatVertices(TRIANGLE, MSAA_COLOR, 8);
const STENCIL_COLOR = [40, 80, 120, 160], LAYER_CLEAR = [8, 8, 8, 8], BLEND_CONSTANT = [1, 0.5, 0.25, 1];
function layerBytes() {
  const [tl, tr, bl, br] = quad([0, 0, 2, 4]);
  const [ftl, ftr, fbl, fbr] = quad([0, 0, 4, 4]);
  const left = flatVertices([tl, bl, tr, tr, bl, br], [255, 255, 255, 255], 4);
  const full = flatVertices([ftl, fbl, ftr, ftr, fbl, fbr], STENCIL_COLOR, 4);
  const bytes = new Uint8Array(left.length + full.length);
  bytes.set(left);
  bytes.set(full, left.length);
  return bytes;
}
const INDIRECT = new Uint8Array(Uint32Array.of(99, 99, 99, 99, 3, 1, 0, 0).buffer);
function storageBase() {
  const words = new Uint32Array(128);
  words.set([1000, 1, 100, 0], 0); // read only without the dynamic offset
  words.set([7, 3, 50, 0], 64);
  return new Uint8Array(words.buffer);
}

// Independent oracle -----------------------------------------------------------------------
function oracle() {
  const out = new Uint8Array(OUT.size).fill(SENTINEL);
  const put = (base, x, y, rgba) => out.set(rgba, base + y * PITCH + x * 4);
  const shifted = ([x0, y0, x1, y1], [dx, dy] = [0, 0]) => [x0 + SHIFT[0] + dx, y0 + SHIFT[1] + dy, x1 + SHIFT[0] + dx, y1 + SHIFT[1] + dy];
  const rects = [[shifted([0, 0, 5, 4]), 0.5, COLORS.q1], [shifted([2, 2, 7, 7]), 0.25, COLORS.q2],
    [shifted([4, 0, 8, 3]), 0.75, COLORS.q3], [shifted([4, 0, 8, 3], [-5, 4]), 0.75, COLORS.q3]];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    let best = null;
    for (const [[x0, y0, x1, y1], depth, color] of rects) {
      if (x >= x0 && x < x1 && y >= y0 && y < y1 && (!best || depth < best[0])) best = [depth, color];
    }
    const t = texel(x, y);
    put(OUT.scene, x, y, best ? best[1].map((c, i) => Math.min(255, c + BIAS[i] + t[i])) : CLEAR);
  }
  // Standard 4x sample positions, shared by Vulkan and WebGPU.
  const samples = [[0.375, 0.125], [0.875, 0.375], [0.125, 0.625], [0.625, 0.875]];
  const edge = ([ax, ay], [bx, by], [px, py]) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    let covered = 0;
    for (const [sx, sy] of samples) {
      const point = [x + sx, y + sy];
      const e = [0, 1, 2].map(i => edge(TRIANGLE[i], TRIANGLE[(i + 1) % 3], point));
      assert.ok(e.every(value => Math.abs(value) > 1e-3), 'oracle samples must avoid triangle edges');
      if (e.every(value => value > 0) || e.every(value => value < 0)) covered++;
    }
    put(OUT.msaa, x, y, MSAA_COLOR.map(c => c * covered / 4));
  }
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const stencil = x < 2, scissor = x >= 1 && x < 4 && y < 3;
    put(OUT.layer, x, y, stencil && scissor
      ? LAYER_CLEAR.map((c, i) => c + STENCIL_COLOR[i] * BLEND_CONSTANT[i]) : LAYER_CLEAR);
  }
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) put(OUT.mip0, x, y, [0, 0, 0, 0]);
  const view = new DataView(out.buffer);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) view.setUint32(OUT.storage + y * PITCH + x * 4, 7 + 3 * x + 50 * y, true);
  return out;
}

// Pipeline descriptions shared by both arms ---------------------------------------------------
const sceneBuffers = [
  { arrayStride: 16, attributes: [{ format: 'float32x3', offset: 0, shaderLocation: 0 }, { format: 'unorm8x4', offset: 12, shaderLocation: 1 }] },
  { arrayStride: 8, stepMode: 'instance', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 2 }] },
];
const flatBuffers = [{ arrayStride: 12, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 },
  { format: 'unorm8x4', offset: 8, shaderLocation: 1 }] }];
const sceneLayout = [
  { binding: 0, visibility: 1, buffer: { type: 'uniform' } },
  { binding: 1, visibility: 2, buffer: { type: 'read-only-storage' } },
  { binding: 2, visibility: 2, texture: { sampleType: 'float' } },
  { binding: 3, visibility: 2, sampler: { type: 'filtering' } },
];
const storageLayout = [
  { binding: 0, visibility: 4, buffer: { type: 'uniform', hasDynamicOffset: true } },
  { binding: 1, visibility: 4, storageTexture: { access: 'write-only', format: 'r32uint' } },
];
const stencilState = (compare, passOp) => ({ compare, passOp, failOp: 'keep', depthFailOp: 'keep' });
const stencilWrite = { format: 'depth24plus-stencil8', depthWriteEnabled: false, depthCompare: 'always',
  stencilFront: stencilState('always', 'replace'), stencilBack: stencilState('always', 'replace') };
const stencilTest = { format: 'depth24plus-stencil8', depthWriteEnabled: false, depthCompare: 'always',
  stencilFront: stencilState('equal', 'keep'), stencilBack: stencilState('equal', 'keep') };
const constantBlend = { color: { srcFactor: 'constant', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } };
const unorm = values => values.map(n => n / 255);

// Records one pass list against an abstract pass recorder (JS driver commands or WebGPU pass).
function sceneCommands(r) {
  r.setPipeline(r.scenePipeline);
  r.setBindGroup(0, r.sceneGroup);
  r.setVertexBuffer(0, r.vertices);
  r.setVertexBuffer(1, r.instances);
  r.setIndexBuffer(r.indices, 'uint16');
  r.drawIndexed(6, 1, 0, 0, 0);
  r.draw(6, 1, 4, 0);
  r.drawIndexed(6, 2, 6, 10, 1);
  r.drawIndexed(3, 1, 12, 14, 0);
}
function layerCommands(r) {
  r.setPipeline(r.stencilWrite);
  r.setStencilReference(3);
  r.setVertexBuffer(0, r.layerVertices);
  r.draw(6, 1, 0, 0);
  r.setPipeline(r.stencilTest);
  r.setBlendConstant(BLEND_CONSTANT);
  r.setViewport(0, 0, 4, 4, 0, 1);
  r.setScissorRect(1, 0, 3, 3);
  r.draw(6, 1, 6, 0);
}

// JavaScript arm ---------------------------------------------------------------------------
async function runJavaScript(adapterType) {
  const host = await (await import('./vulkan-host.js')).loadVulkanHost();
  const { openVulkanBufferDriver } = await import('./vulkan-buffer-driver.js');
  const driver = openVulkanBufferDriver(host.openTransport({}), adapterType);
  try {
    const buffer = (bytes, usage) => {
      const item = driver.allocate(Math.ceil(bytes.byteLength / 4) * 4, usage | USAGE.COPY_DST);
      driver.write(item, 0, bytes);
      return item;
    };
    const output = driver.allocate(OUT.size, USAGE.COPY_DST | USAGE.MAP_READ);
    driver.write(output, 0, new Uint8Array(OUT.size).fill(SENTINEL));
    const staging = buffer(sampledBytes(), USAGE.COPY_SRC);
    const sampled = driver.createTexture({ format: 'rgba8unorm', width: 8, height: 8, usage: TEX.BINDING | TEX.COPY_DST });
    await driver.submitCommands([{ textureCopy: { texture: sampled, buffer: staging, offset: 0, pitch: PITCH, width: 8, height: 8, upload: true } }]);
    driver.release(staging);

    const r = {};
    const color = driver.createTexture({ format: 'rgba8unorm', width: 8, height: 8, usage: TEX.RENDER | TEX.COPY_SRC });
    const depth = driver.createTexture({ format: 'depth32float', width: 8, height: 8, usage: TEX.RENDER });
    const msaa = driver.createTexture({ format: 'rgba8unorm', width: 8, height: 8, sampleCount: 4, usage: TEX.RENDER });
    const resolve = driver.createTexture({ format: 'rgba8unorm', width: 8, height: 8, usage: TEX.RENDER | TEX.COPY_SRC });
    const layers = driver.createTexture({ format: 'rgba8unorm', width: 8, height: 8, depthOrArrayLayers: 2, mipLevelCount: 2,
      usage: TEX.RENDER | TEX.COPY_SRC });
    const stencil = driver.createTexture({ format: 'depth24plus-stencil8', width: 4, height: 4, usage: TEX.RENDER });
    const store = driver.createTexture({ format: 'r32uint', width: 8, height: 8, usage: TEX.STORAGE | TEX.COPY_SRC });
    const sampler = driver.createSampler({});
    const sceneGroupLayout = driver.createBindGroupLayout(sceneLayout);
    const scenePipelineLayout = driver.createPipelineLayout([sceneGroupLayout]);
    const emptyLayout = driver.createPipelineLayout([]);
    const storageGroupLayout = driver.createBindGroupLayout(storageLayout);
    const storagePipelineLayout = driver.createPipelineLayout([storageGroupLayout]);
    const uniforms = buffer(uniformBytes(), USAGE.UNIFORM);
    const bias = buffer(biasBytes(), USAGE.STORAGE);
    r.vertices = buffer(sceneVertices(), USAGE.VERTEX);
    r.instances = buffer(INSTANCES, USAGE.VERTEX);
    r.indices = buffer(INDICES, USAGE.INDEX);
    r.layerVertices = buffer(layerBytes(), USAGE.VERTEX);
    const triangle = buffer(triangleBytes(), USAGE.VERTEX);
    const indirect = buffer(INDIRECT, USAGE.INDIRECT);
    const storageUniform = buffer(storageBase(), USAGE.UNIFORM);
    r.sceneGroup = driver.createBindGroup(sceneGroupLayout, [
      { binding: 0, buffer: uniforms, offset: 256, size: 16 }, { binding: 1, buffer: bias, size: 16 },
      { binding: 2, view: driver.createView(sampled) }, { binding: 3, sampler }]);
    const storageGroup = driver.createBindGroup(storageGroupLayout, [
      { binding: 0, buffer: storageUniform, offset: 0, size: 16 }, { binding: 1, view: driver.createView(store) }]);
    const vertex = spirv => ({ spirv, entryPoint: 'main' });
    r.scenePipeline = driver.createRenderPipeline({ layout: scenePipelineLayout,
      vertex: { ...vertex(sceneVertex()), buffers: sceneBuffers },
      fragment: { ...vertex(sceneFragment()), targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' } });
    const msaaPipeline = driver.createRenderPipeline({ layout: emptyLayout,
      vertex: { ...vertex(flatVertex()), buffers: flatBuffers },
      fragment: { ...vertex(flatFragment()), targets: [{ format: 'rgba8unorm' }] }, multisample: { count: 4 } });
    r.stencilWrite = driver.createRenderPipeline({ layout: emptyLayout,
      vertex: { ...vertex(flatVertex()), buffers: flatBuffers },
      fragment: { ...vertex(flatFragment()), targets: [{ format: 'rgba8unorm', writeMask: 0 }] }, depthStencil: stencilWrite });
    r.stencilTest = driver.createRenderPipeline({ layout: emptyLayout,
      vertex: { ...vertex(flatVertex()), buffers: flatBuffers },
      fragment: { ...vertex(flatFragment()), targets: [{ format: 'rgba8unorm', blend: constantBlend }] }, depthStencil: stencilTest });
    const computePipeline = driver.createComputePipeline({ spirv: storageCompute(), entryPoint: 'main',
      workgroupSize: [4, 4, 1], layout: storagePipelineLayout });

    const commands = [];
    const recorder = Object.fromEntries(['setPipeline', 'setBindGroup', 'setVertexBuffer', 'setIndexBuffer', 'draw',
      'drawIndexed', 'setStencilReference', 'setBlendConstant', 'setViewport', 'setScissorRect']
      .map(op => [op, (...args) => commands.push([op, ...args])]));
    sceneCommands({ ...r, ...recorder });
    const scene = commands.splice(0);
    layerCommands({ ...r, ...recorder });
    const layered = commands.splice(0);
    const readback = (texture, offset, width, height, extra = {}) => ({ textureCopy: { texture, buffer: output, offset,
      pitch: PITCH, width, height, upload: false, ...extra } });
    const work = driver.submitCommands([
      { renderPass: { colorAttachments: [{ view: driver.createView(color), loadOp: 'clear', storeOp: 'store', clearValue: unorm(CLEAR) }],
        depthStencilAttachment: { view: driver.createView(depth), depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1 },
        commands: scene } },
      { renderPass: { colorAttachments: [{ view: driver.createView(msaa), resolveTarget: driver.createView(resolve),
        loadOp: 'clear', storeOp: 'discard', clearValue: [0, 0, 0, 0] }],
      commands: [['setPipeline', msaaPipeline], ['setVertexBuffer', 0, triangle], ['drawIndirect', indirect, 16]] } },
      { renderPass: { colorAttachments: [{ view: driver.createView(layers, { dimension: '2d', baseMipLevel: 1, mipLevelCount: 1,
        baseArrayLayer: 1, arrayLayerCount: 1 }), loadOp: 'clear', storeOp: 'store', clearValue: unorm(LAYER_CLEAR) }],
      depthStencilAttachment: { view: driver.createView(stencil), depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1,
        stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 0 }, commands: layered } },
      { dispatch: { pipeline: computePipeline, counts: [2, 2, 1], groups: [{ group: storageGroup, offsets: [256] }] } },
      readback(color, OUT.scene, 8, 8), readback(resolve, OUT.msaa, 8, 8),
      readback(layers, OUT.layer, 4, 4, { mipLevel: 1, z: 1 }), readback(layers, OUT.mip0, 8, 8, { z: 1 }),
      readback(store, OUT.storage, 8, 8),
    ]);
    // Release every input while the work is in flight; fences retain what the GPU still uses.
    for (const texture of [sampled, color, depth, msaa, resolve, layers, stencil, store]) driver.releaseTexture(texture);
    for (const item of [uniforms, bias, r.vertices, r.instances, r.indices, r.layerVertices, triangle, indirect, storageUniform]) {
      driver.release(item);
    }
    for (const pipeline of [r.scenePipeline, msaaPipeline, r.stencilWrite, r.stencilTest]) driver.releaseRenderPipeline(pipeline);
    driver.releaseComputePipeline(computePipeline);
    for (const group of [r.sceneGroup, storageGroup]) driver.releaseBindGroup(group);
    for (const layout of [scenePipelineLayout, emptyLayout, storagePipelineLayout]) driver.releasePipelineLayout(layout);
    for (const layout of [sceneGroupLayout, storageGroupLayout]) driver.releaseBindGroupLayout(layout);
    driver.releaseSampler(sampler);
    const retainedInFlight = driver.diagnostics().retained;
    await work;
    const retainedAfter = driver.diagnostics().retained;
    assert.equal(retainedAfter, 1, 'only the readback buffer survives the fence');
    assert.ok(retainedInFlight > retainedAfter, 'in-flight work retained released objects');
    const bytes = driver.read(output, 0, OUT.size);
    return { bytes, adapter: driver.info, provider: 'doe-js', retainedInFlight, retainedAfter,
      submissions: driver.diagnostics().nativeSubmissions };
  } finally { await driver.close(); }
}

// Doe C control ----------------------------------------------------------------------------
async function runC(software) {
  assert.ok(process.env.DOE_WEBGPU_LIB, 'select the C control library explicitly');
  const control = await import('../../packages/doe-gpu/src/native.js');
  const device = await control.requestRawDevice({ adapterOptions: { backend: 'vulkan', forceFallbackAdapter: software } });
  try {
    assert.equal(control.providerInfo().libraryFlavor, 'doe-c');
    assert.equal(device.adapterInfo.isFallbackAdapter, software, 'C control selected the wrong adapter class');
    device.pushErrorScope('validation');
    const buffer = (bytes, usage) => {
      const item = device.createBuffer({ size: Math.ceil(bytes.byteLength / 4) * 4, usage: usage | USAGE.COPY_DST });
      device.queue.writeBuffer(item, 0, bytes);
      return item;
    };
    const output = buffer(new Uint8Array(OUT.size).fill(SENTINEL), USAGE.MAP_READ);
    const texture = desc => device.createTexture({ dimension: '2d', ...desc });
    const sampled = texture({ format: 'rgba8unorm', size: [8, 8], usage: TEX.BINDING | TEX.COPY_DST });
    const staging = buffer(sampledBytes(), USAGE.COPY_SRC);
    let encoder = device.createCommandEncoder();
    encoder.copyBufferToTexture({ buffer: staging, bytesPerRow: PITCH }, { texture: sampled }, [8, 8]);
    device.queue.submit([encoder.finish()]);
    staging.destroy();
    const color = texture({ format: 'rgba8unorm', size: [8, 8], usage: TEX.RENDER | TEX.COPY_SRC });
    const depth = texture({ format: 'depth32float', size: [8, 8], usage: TEX.RENDER });
    const msaa = texture({ format: 'rgba8unorm', size: [8, 8], sampleCount: 4, usage: TEX.RENDER });
    const resolve = texture({ format: 'rgba8unorm', size: [8, 8], usage: TEX.RENDER | TEX.COPY_SRC });
    const layers = texture({ format: 'rgba8unorm', size: [8, 8, 2], mipLevelCount: 2, usage: TEX.RENDER | TEX.COPY_SRC });
    const stencil = texture({ format: 'depth24plus-stencil8', size: [4, 4], usage: TEX.RENDER });
    const store = texture({ format: 'r32uint', size: [8, 8], usage: TEX.STORAGE | TEX.COPY_SRC });
    const r = {};
    const uniforms = buffer(uniformBytes(), USAGE.UNIFORM), bias = buffer(biasBytes(), USAGE.STORAGE);
    r.vertices = buffer(sceneVertices(), USAGE.VERTEX);
    r.instances = buffer(INSTANCES, USAGE.VERTEX);
    r.indices = buffer(INDICES, USAGE.INDEX);
    r.layerVertices = buffer(layerBytes(), USAGE.VERTEX);
    const triangle = buffer(triangleBytes(), USAGE.VERTEX), indirect = buffer(INDIRECT, USAGE.INDIRECT);
    const storageUniform = buffer(storageBase(), USAGE.UNIFORM);
    const sceneGroupLayout = device.createBindGroupLayout({ entries: sceneLayout });
    const storageGroupLayout = device.createBindGroupLayout({ entries: storageLayout });
    const empty = device.createPipelineLayout({ bindGroupLayouts: [] });
    r.sceneGroup = device.createBindGroup({ layout: sceneGroupLayout, entries: [
      { binding: 0, resource: { buffer: uniforms, offset: 256, size: 16 } }, { binding: 1, resource: { buffer: bias, size: 16 } },
      { binding: 2, resource: sampled.createView() }, { binding: 3, resource: device.createSampler({}) }] });
    const storageGroup = device.createBindGroup({ layout: storageGroupLayout, entries: [
      { binding: 0, resource: { buffer: storageUniform, offset: 0, size: 16 } }, { binding: 1, resource: store.createView() }] });
    const sceneModule = device.createShaderModule({ code: WGSL.scene });
    const flatModule = device.createShaderModule({ code: WGSL.flat });
    const flat = (targets, extra) => device.createRenderPipeline({ layout: empty,
      vertex: { module: flatModule, entryPoint: 'vs', buffers: flatBuffers },
      fragment: { module: flatModule, entryPoint: 'fs', targets }, ...extra });
    r.scenePipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [sceneGroupLayout] }),
      vertex: { module: sceneModule, entryPoint: 'vs', buffers: sceneBuffers },
      fragment: { module: sceneModule, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' } });
    const msaaPipeline = flat([{ format: 'rgba8unorm' }], { multisample: { count: 4 } });
    r.stencilWrite = flat([{ format: 'rgba8unorm', writeMask: 0 }], { depthStencil: stencilWrite });
    r.stencilTest = flat([{ format: 'rgba8unorm', blend: constantBlend }], { depthStencil: stencilTest });
    const computePipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [storageGroupLayout] }),
      compute: { module: device.createShaderModule({ code: WGSL.storage }), entryPoint: 'cs' } });
    encoder = device.createCommandEncoder();
    let pass = encoder.beginRenderPass({
      colorAttachments: [{ view: color.createView(), loadOp: 'clear', storeOp: 'store', clearValue: unorm(CLEAR) }],
      depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1 } });
    sceneCommands({ ...r, ...bindAll(pass) });
    pass.end();
    pass = encoder.beginRenderPass({ colorAttachments: [{ view: msaa.createView(), resolveTarget: resolve.createView(),
      loadOp: 'clear', storeOp: 'discard', clearValue: [0, 0, 0, 0] }] });
    pass.setPipeline(msaaPipeline);
    pass.setVertexBuffer(0, triangle);
    pass.drawIndirect(indirect, 16);
    pass.end();
    pass = encoder.beginRenderPass({
      colorAttachments: [{ view: layers.createView({ dimension: '2d', baseMipLevel: 1, mipLevelCount: 1, baseArrayLayer: 1,
        arrayLayerCount: 1 }), loadOp: 'clear', storeOp: 'store', clearValue: unorm(LAYER_CLEAR) }],
      depthStencilAttachment: { view: stencil.createView(), depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1,
        stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 0 } });
    layerCommands({ ...r, ...bindAll(pass) });
    pass.end();
    const compute = encoder.beginComputePass();
    compute.setPipeline(computePipeline);
    compute.setBindGroup(0, storageGroup, [256]);
    compute.dispatchWorkgroups(2, 2, 1);
    compute.end();
    const readback = (source, offset, size, extra = {}) =>
      encoder.copyTextureToBuffer({ texture: source, ...extra }, { buffer: output, offset, bytesPerRow: PITCH }, size);
    readback(color, OUT.scene, [8, 8]);
    readback(resolve, OUT.msaa, [8, 8]);
    readback(layers, OUT.layer, [4, 4], { mipLevel: 1, origin: [0, 0, 1] });
    readback(layers, OUT.mip0, [8, 8], { origin: [0, 0, 1] });
    readback(store, OUT.storage, [8, 8]);
    device.queue.submit([encoder.finish()]);
    for (const item of [sampled, color, depth, msaa, resolve, layers, stencil, store, uniforms, bias, r.vertices, r.instances,
      r.indices, r.layerVertices, triangle, indirect, storageUniform]) item.destroy();
    await output.mapAsync(USAGE.MAP_READ);
    const bytes = new Uint8Array(output.getMappedRange()).slice();
    output.unmap();
    assert.equal(await device.popErrorScope(), null);
    return { bytes, adapter: device.adapterInfo, provider: 'doe-c' };
  } finally { device.destroy(); }
}
function bindAll(pass) {
  return Object.fromEntries(['setPipeline', 'setBindGroup', 'setVertexBuffer', 'setIndexBuffer', 'draw', 'drawIndexed',
    'setStencilReference', 'setBlendConstant', 'setViewport', 'setScissorRect'].map(op => [op, pass[op].bind(pass)]));
}

const expected = oracle();
const result = mode.startsWith('c-') ? await runC(mode === 'c-vulkan-software') : await runJavaScript(mode);
const mismatches = [];
for (let i = 0; i < expected.length && mismatches.length < 8; i++) {
  if (result.bytes[i] !== expected[i]) mismatches.push({ offset: i, actual: result.bytes[i], expected: expected[i] });
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
console.log(JSON.stringify({ provider: result.provider, backend: 'vulkan', mode, adapter: result.adapter,
  checks: ['indexed+instanced depth-tested draws', 'back-face culling', 'uniform offset', 'read-only storage', 'sampled texture',
    '4x MSAA resolve via drawIndirect', 'mip/layer subresource attachment', 'stencil write/test', 'constant blend',
    'scissor and viewport', 'dynamic-offset uniform', 'r32uint storage texture'],
  bytes: result.bytes.length, sha256: sha256(result.bytes), oracleSHA256: sha256(expected), mismatches,
  ...(result.retainedInFlight !== undefined && { retainedInFlight: result.retainedInFlight, retainedAfter: result.retainedAfter,
    nativeSubmissions: result.submissions }) }));
assert.deepEqual(mismatches, [], 'readback differs from the independent oracle');
