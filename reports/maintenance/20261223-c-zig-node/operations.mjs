// DOE_GPU_ENTRY=<file URL of doe-gpu/src/index.js> DOE_WEBGPU_LIB=<library> node operations.mjs <operation>
import assert from 'node:assert/strict';
const root = process.env.DOE_GPU_ENTRY;
const doe = await import(root);
const target = {};
doe.setupGlobals(target);
const { GPUTextureUsage: T, GPUBufferUsage: B, GPUMapMode: M } = target;
const gpu = target.navigator.gpu;
const name = process.argv[2];

async function open(features = []) {
  const adapter = await gpu.requestAdapter() ?? await gpu.requestAdapter({ forceFallbackAdapter: true });
  if (!adapter) throw new Error('no adapter');
  const missing = features.filter((f) => !adapter.features.has(f));
  if (missing.length) { console.log(`NOT OFFERED ${name}: adapter lacks ${missing}`); process.exit(3); }
  const device = await adapter.requestDevice({ requiredFeatures: features });
  device.onuncapturederror = (e) => console.log(`  uncaptured error: ${e.error.message}`);
  return device;
}
async function scoped(device, label, action) {
  device.pushErrorScope('validation'); device.pushErrorScope('internal');
  let value, thrown;
  try { value = await action(); } catch (error) { thrown = error; }
  const internal = await device.popErrorScope(), validation = await device.popErrorScope();
  const error = internal ?? validation;
  if (error) console.log(`  ${label}: ${error.constructor.name}: ${error.message}`);
  if (thrown) throw thrown;
  if (error) throw new Error(`${label}: ${error.message}`);
  return value;
}
async function bytesOf(device, texture, [w, h, d = 1], mipLevel = 0) {
  const buffer = device.createBuffer({ size: 256 * h * d, usage: B.COPY_DST | B.MAP_READ });
  const e = device.createCommandEncoder();
  e.copyTextureToBuffer({ texture, mipLevel }, { buffer, bytesPerRow: 256, rowsPerImage: h }, [w, h, d]);
  device.queue.submit([e.finish()]);
  await buffer.mapAsync(M.READ);
  return new Uint8Array(buffer.getMappedRange()).slice();
}
async function storage(device, code, entries, floats) {
  const module = device.createShaderModule({ code });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const out = device.createBuffer({ size: floats * 4, usage: B.STORAGE | B.COPY_SRC });
  const read = device.createBuffer({ size: floats * 4, usage: B.COPY_DST | B.MAP_READ });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: [...entries, { binding: 9, resource: { buffer: out } }] });
  const e = device.createCommandEncoder(), p = e.beginComputePass();
  p.setPipeline(pipeline); p.setBindGroup(0, group); p.dispatchWorkgroups(1); p.end();
  e.copyBufferToBuffer(out, 0, read, 0, floats * 4);
  device.queue.submit([e.finish()]);
  await read.mapAsync(M.READ);
  return Array.from(new Float32Array(read.getMappedRange()));
}
const full = `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  if (i == 0u) { return vec4f(-1.0, -1.0, 0.5, 1.0); } if (i == 1u) { return vec4f(3.0, -1.0, 0.5, 1.0); } return vec4f(-1.0, 3.0, 0.5, 1.0); }`;

const operations = {
  async points() {
    const device = await open();
    await scoped(device, 'points', async () => {
      const module = device.createShaderModule({ code: `
        @vertex fn vs(@location(0) p: vec2f) -> @builtin(position) vec4f { return vec4f(p, 0.0, 1.0); }
        @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }` });
      const pipeline = device.createRenderPipeline({ layout: 'auto', primitive: { topology: 'point-list' },
        vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }] },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] } });
      const at = [[0, 0], [3, 1], [7, 3], [5, 2]];
      const data = new Float32Array(at.flatMap(([x, y]) => [-1 + (x + 0.5) / 4, 1 - (y + 0.5) / 2]));
      const vertices = device.createBuffer({ size: 32, usage: B.VERTEX | B.COPY_DST });
      device.queue.writeBuffer(vertices, 0, data);
      const texture = device.createTexture({ size: [8, 4], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
      const e = device.createCommandEncoder();
      const p = e.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }] });
      p.setPipeline(pipeline); p.setVertexBuffer(0, vertices); p.draw(4); p.end();
      device.queue.submit([e.finish()]);
      const b = await bytesOf(device, texture, [8, 4]);
      const map = [0, 1, 2, 3].map((y) => Array.from({ length: 8 }, (_, x) => (b[y * 256 + x * 4] ? '#' : '.')).join(''));
      console.log('  ' + map.join(' '));
      assert.deepEqual(map, ['#.......', '...#....', '.....#..', '.......#']);
    });
  },
  async slices() {
    const device = await open();
    await scoped(device, 'slices', async () => {
      const texture = device.createTexture({ dimension: '3d', size: [4, 2, 4], mipLevelCount: 2, format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
      const module = device.createShaderModule({ code: `${full}
        struct O { @location(0) a: vec4f, @location(1) b: vec4f }
        @fragment fn fs() -> O { return O(vec4f(1.0), vec4f(0.0, 0.0, 1.0, 1.0)); }` });
      const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }, { format: 'rgba8unorm' }] } });
      const slice = (mip, depthSlice, clearValue) => ({ view: texture.createView({ baseMipLevel: mip, mipLevelCount: 1 }), depthSlice, clearValue, loadOp: 'clear', storeOp: 'store' });
      const e = device.createCommandEncoder();
      let p = e.beginRenderPass({ colorAttachments: [slice(0, 1, [1, 0, 0, 1]), slice(0, 3, [0, 1, 0, 1])] });
      p.setPipeline(pipeline); p.draw(3); p.end();
      e.beginRenderPass({ colorAttachments: [slice(1, 1, [0, 1, 0, 1])] }).end();
      device.queue.submit([e.finish()]);
      const first = (b, h, z) => Array.from(b.subarray(z * h * 256, z * h * 256 + 4));
      const b0 = await bytesOf(device, texture, [4, 2, 4]), b1 = await bytesOf(device, texture, [2, 1, 2], 1);
      const got = [0, 1, 2, 3].map((z) => first(b0, 2, z)).concat([0, 1].map((z) => first(b1, 1, z)));
      console.log('  ' + JSON.stringify(got));
      assert.deepEqual(got, [[0, 0, 0, 0], [255, 255, 255, 255], [0, 0, 0, 0], [0, 0, 255, 255], [0, 0, 0, 0], [0, 255, 0, 255]]);
    });
  },
  async depth() { await depthCase('depth32float', false); },
  async stencil() { await depthCase('depth24plus-stencil8', true); },
  async stencilonly() { await depthCase('stencil8', true, false); },
  async sliceclear() {
    const device = await open();
    await scoped(device, 'slice clear', async () => {
      const texture = device.createTexture({ dimension: '3d', size: [2, 2, 2], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
      const e = device.createCommandEncoder();
      e.beginRenderPass({ colorAttachments: [{ view: texture.createView(), depthSlice: 1, clearValue: [0, 1, 0, 1], loadOp: 'clear', storeOp: 'store' }] }).end();
      device.queue.submit([e.finish()]);
      const b = await bytesOf(device, texture, [2, 2, 2]);
      const got = [0, 1].map((z) => Array.from(b.subarray(z * 512, z * 512 + 4)));
      console.log('  ' + JSON.stringify(got));
      assert.deepEqual(got, [[0, 0, 0, 0], [0, 255, 0, 255]]);
    });
  },
  // Comparison read of the read-only depth attachment, and the same after the pass.
  async depthcompare() { await generic('depth32float', true, true); },
  async depthcomparelater() { await generic('depth32float', false, true); },
  // Only the stencil aspect of the combined format is read.
  async combinedstencil() { await generic('depth24plus-stencil8', true, false); },
  async combinedstencillater() { await generic('depth24plus-stencil8', false, false); },
  async depthsampler() { await depthSampled(true); },
  async depthsamplerlater() { await depthSampled(false); },
  async samplelater() { await depthCase('depth24plus-stencil8', true, true, false); },
  async depthlater() { await depthCase('depth32float', false, true, false); },
  async anisotropy() {
    const device = await open();
    const code = `@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var s: sampler;
      @group(0) @binding(9) var<storage, read_write> o: array<vec4f, 1>;
      @compute @workgroup_size(1) fn main() { o[0] = textureSampleLevel(t, s, vec2f(0.75, 0.5), 0); }`;
    const texture = device.createTexture({ size: [2, 1], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST });
    device.queue.writeTexture({ texture }, new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]), { bytesPerRow: 8 }, [2, 1]);
    const failed = [];
    for (const maxAnisotropy of [1, 4, 16, 17, 1000]) {
      try {
        const v = await scoped(device, `maxAnisotropy ${maxAnisotropy}`, async () => storage(device, code, [
          { binding: 0, resource: texture.createView() },
          { binding: 1, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy }) }], 4));
        console.log(`  ${maxAnisotropy}: ${v}`);
        assert.deepEqual(v, [0, 0, 1, 1]);
      } catch (error) { console.log(`  ${maxAnisotropy}: ${error.message}`); failed.push(maxAnisotropy); }
    }
    assert.deepEqual(failed, []);
  },
  async swizzle() {
    const device = await open(['texture-component-swizzle']);
    await scoped(device, 'swizzle', async () => {
      const texture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST });
      device.queue.writeTexture({ texture }, new Uint8Array([0, 51, 102, 255]), { bytesPerRow: 4 }, [1, 1]);
      const v = await storage(device, `@group(0) @binding(0) var t: texture_2d<f32>;
        @group(0) @binding(9) var<storage, read_write> o: array<vec4f, 1>;
        @compute @workgroup_size(1) fn main() { o[0] = textureLoad(t, vec2i(0), 0); }`,
      [{ binding: 0, resource: texture.createView({ swizzle: 'ba0r' }) }], 4);
      const got = v.map((x) => Math.round(x * 255));
      console.log('  ' + got);
      assert.deepEqual(got, [102, 255, 0, 0]);
    });
  },
  async bgrastorage() {
    const device = await open(['bgra8unorm-storage']);
    await scoped(device, 'bgra8unorm storage', async () => {
      const texture = device.createTexture({ size: [1, 1], format: 'bgra8unorm', usage: T.STORAGE_BINDING | T.COPY_SRC });
      const v = await storage(device, `@group(0) @binding(0) var t: texture_storage_2d<bgra8unorm, write>;
        @group(0) @binding(9) var<storage, read_write> o: array<vec4f, 1>;
        @compute @workgroup_size(1) fn main() { textureStore(t, vec2i(0), vec4f(1.0, 0.0, 0.0, 1.0)); o[0] = vec4f(1.0); }`,
      [{ binding: 0, resource: texture.createView() }], 4);
      assert.equal(v[0], 1);
      const got = Array.from((await bytesOf(device, texture, [1, 1])).subarray(0, 4));
      console.log('  ' + got);
      assert.deepEqual(got, [0, 0, 255, 255]);
    });
  },
  async tier1() {
    const device = await open(['texture-formats-tier1']);
    await scoped(device, 'r16unorm', async () => {
      const texture = device.createTexture({ size: [1, 1], format: 'r16unorm', usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT | T.COPY_DST });
      device.queue.writeTexture({ texture }, new Uint16Array([65535]), { bytesPerRow: 2 }, [1, 1]);
      const v = await storage(device, `@group(0) @binding(0) var t: texture_2d<f32>;
        @group(0) @binding(9) var<storage, read_write> o: array<vec4f, 1>;
        @compute @workgroup_size(1) fn main() { o[0] = textureLoad(t, vec2i(0), 0); }`,
      [{ binding: 0, resource: texture.createView() }], 4);
      console.log('  ' + v);
      assert.equal(v[0], 1);
    });
  },
  async tier2() {
    const device = await open(['texture-formats-tier2']);
    await scoped(device, 'rgba8unorm read_write', async () => {
      const texture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: T.STORAGE_BINDING });
      const v = await storage(device, `@group(0) @binding(0) var t: texture_storage_2d<rgba8unorm, read_write>;
        @group(0) @binding(9) var<storage, read_write> o: array<vec4f, 1>;
        @compute @workgroup_size(1) fn main() { textureStore(t, vec2i(0), vec4f(1.0, 0.0, 1.0, 1.0)); o[0] = textureLoad(t, vec2i(0)); }`,
      [{ binding: 0, resource: texture.createView() }], 4);
      console.log('  ' + v);
      assert.deepEqual(v, [1, 0, 1, 1]);
    });
  },
  async tier2separate() {
    const device = await open(['texture-formats-tier2']);
    await scoped(device, 'rgba8unorm read_write in two dispatches', async () => {
      const texture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: T.STORAGE_BINDING });
      const head = `@group(0) @binding(0) var t: texture_storage_2d<rgba8unorm, read_write>;
        @group(0) @binding(9) var<storage, read_write> o: array<vec4f, 1>;`;
      const entries = [{ binding: 0, resource: texture.createView() }];
      await storage(device, `${head} @compute @workgroup_size(1) fn main() { textureStore(t, vec2i(0), vec4f(1.0, 0.0, 1.0, 1.0)); o[0] = vec4f(1.0); }`, entries, 4);
      const v = await storage(device, `${head} @compute @workgroup_size(1) fn main() { o[0] = textureLoad(t, vec2i(0)); }`, entries, 4);
      console.log('  ' + v);
      assert.deepEqual(v, [1, 0, 1, 1]);
    });
  },
  async r32readwrite() {
    const device = await open();
    await scoped(device, 'r32float read_write', async () => {
      const texture = device.createTexture({ size: [1, 1], format: 'r32float', usage: T.STORAGE_BINDING });
      const v = await storage(device, `@group(0) @binding(0) var t: texture_storage_2d<r32float, read_write>;
        @group(0) @binding(9) var<storage, read_write> o: array<vec4f, 1>;
        @compute @workgroup_size(1) fn main() { textureStore(t, vec2i(0), vec4f(3.0, 0.0, 0.0, 1.0)); o[0] = textureLoad(t, vec2i(0)); }`,
      [{ binding: 0, resource: texture.createView() }], 4);
      console.log('  ' + v);
      assert.deepEqual(v, [3, 0, 0, 1]);
    });
  },
  // Sample one subresource of a texture while rendering to another one of it.
  async mipgen() { await sameTexture({ mipLevelCount: 2, size: [4, 4] }, { baseMipLevel: 0, mipLevelCount: 1 },
    { baseMipLevel: 1, mipLevelCount: 1 }, [2, 2], 1, 0); },
  async layergen() { await sameTexture({ size: [4, 4, 2] }, { dimension: '2d', baseArrayLayer: 0, arrayLayerCount: 1 },
    { dimension: '2d', baseArrayLayer: 1, arrayLayerCount: 1 }, [4, 4], 0, 1); },
  // multisample.mask without a fragment stage.
  async depthmask() {
    const device = await open();
    await scoped(device, 'depth-only sample mask', async () => {
      const module = device.createShaderModule({ code: full });
      const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' },
        multisample: { count: 4, mask: 0x5 },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' } });
      const depth = device.createTexture({ size: [2, 2], sampleCount: 4, format: 'depth32float', usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
      const e = device.createCommandEncoder();
      const p = e.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depth.createView(),
        depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 } });
      p.setPipeline(pipeline); p.draw(3); p.end();
      device.queue.submit([e.finish()]);
      const v = await storage(device, `
        @group(0) @binding(0) var t: texture_depth_multisampled_2d;
        @group(0) @binding(9) var<storage, read_write> o: vec4f;
        @compute @workgroup_size(1) fn main() { let c = vec2i(1, 1);
          o = vec4f(textureLoad(t, c, 0), textureLoad(t, c, 1), textureLoad(t, c, 2), textureLoad(t, c, 3)); }`,
        [{ binding: 0, resource: depth.createView() }], 4);
      console.log('  samples: ' + v);
      assert.deepEqual(v, [0.5, 1, 0.5, 1]);
    });
  },
  async info() {
    const adapter = await gpu.requestAdapter();
    console.log(JSON.stringify({ provider: doe.providerInfo?.(), features: [...adapter.features].sort(), info: { vendor: adapter.info.vendor, architecture: adapter.info.architecture, description: adapter.info.description } }));
  },
};
async function generic(format, attached, compare) {
  const device = await open();
  await scoped(device, format, async () => {
    const st = format.includes('stencil');
    const ds = device.createTexture({ size: [4, 4], format, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    const view = ds.createView();
    let e = device.createCommandEncoder();
    e.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.25,
      ...(st ? { stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 7 } : {}) } }).end();
    device.queue.submit([e.finish()]);
    const module = device.createShaderModule({ code: `
      ${compare ? '@group(0) @binding(0) var depth: texture_depth_2d; @group(0) @binding(1) var s: sampler_comparison;' : '@group(0) @binding(0) var stencil: texture_2d<u32>;'}
      ${full}
      @fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
        ${compare ? 'let lo = textureSampleCompareLevel(depth, s, at.xy / 4.0, 0.2); let hi = textureSampleCompareLevel(depth, s, at.xy / 4.0, 0.3); return vec4f(lo, hi, 0.0, 1.0);'
    : 'return vec4f(f32(textureLoad(stencil, vec2i(at.xy), 0).r), 0.0, 0.0, 1.0);'} }` });
    const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba32float' }] },
      ...(attached ? { depthStencil: { format, depthWriteEnabled: false, depthCompare: 'always' } } : {}) });
    const color = device.createTexture({ size: [4, 4], format: 'rgba32float', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: compare
      ? [{ binding: 0, resource: view }, { binding: 1, resource: device.createSampler({ compare: 'less' }) }]
      : [{ binding: 0, resource: ds.createView({ aspect: 'stencil-only' }) }] });
    e = device.createCommandEncoder();
    const p = e.beginRenderPass({ colorAttachments: [{ view: color.createView(), loadOp: 'clear', storeOp: 'store' }],
      ...(attached ? { depthStencilAttachment: { view, depthReadOnly: true, ...(st ? { stencilReadOnly: true } : {}) } } : {}) });
    p.setPipeline(pipeline); p.setBindGroup(0, group); p.draw(3); p.end();
    device.queue.submit([e.finish()]);
    const got = Array.from(new Float32Array((await bytesOf(device, color, [4, 4])).buffer).subarray(0, 4));
    console.log('  first texel: ' + got);
    assert.deepEqual(got, compare ? [1, 0, 0, 1] : [7, 0, 0, 1]);
  });
}
// Depth read through a non-filtering sampler: no textureLoad on a depth texture.
async function depthSampled(attached) {
  const device = await open();
  await scoped(device, 'depth32float sampled', async () => {
    const ds = device.createTexture({ size: [4, 4], format: 'depth32float', usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    const view = ds.createView();
    let e = device.createCommandEncoder();
    e.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.25 } }).end();
    device.queue.submit([e.finish()]);
    const module = device.createShaderModule({ code: `
      @group(0) @binding(0) var depth: texture_depth_2d;
      @group(0) @binding(1) var s: sampler;
      ${full}
      @fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
        let d = textureSampleLevel(depth, s, at.xy / 4.0, 0);
        return vec4f(d, 7.0, 0.0, 1.0); }` });
    const layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: 2, texture: { sampleType: 'depth' } },
      { binding: 1, visibility: 2, sampler: { type: 'non-filtering' } }] });
    const pipeline = device.createRenderPipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba32float' }] },
      ...(attached ? { depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always' } } : {}) });
    const color = device.createTexture({ size: [4, 4], format: 'rgba32float', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
    const group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: view }, { binding: 1, resource: device.createSampler() }] });
    e = device.createCommandEncoder();
    const p = e.beginRenderPass({ colorAttachments: [{ view: color.createView(), loadOp: 'clear', storeOp: 'store' }],
      ...(attached ? { depthStencilAttachment: { view, depthReadOnly: true } } : {}) });
    p.setPipeline(pipeline); p.setBindGroup(0, group); p.draw(3); p.end();
    device.queue.submit([e.finish()]);
    const texels = new Float32Array((await bytesOf(device, color, [4, 4])).buffer);
    console.log('  first texel: ' + Array.from(texels.subarray(0, 4)));
    assert.deepEqual(Array.from(texels.subarray(0, 4)), [0.25, 7, 0, 1]);
  });
}
async function sameTexture(shape, from, to, extent, mipLevel, layer) {
  const device = await open();
  await scoped(device, 'one texture sampled and rendered', async () => {
    const texture = device.createTexture({ format: 'rgba8unorm', ...shape,
      usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING | T.COPY_DST | T.COPY_SRC });
    device.queue.writeTexture({ texture }, new Uint8Array(64).map((_, i) => [10, 20, 30, 255][i & 3]), { bytesPerRow: 16 }, [4, 4]);
    const module = device.createShaderModule({ code: `
      @group(0) @binding(0) var t: texture_2d<f32>;
      ${full}
      @fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f { return textureLoad(t, vec2i(at.xy), 0).bgra; }` });
    const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] } });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: texture.createView(from) }] });
    const e = device.createCommandEncoder();
    const p = e.beginRenderPass({ colorAttachments: [{ view: texture.createView(to), loadOp: 'clear', storeOp: 'store' }] });
    p.setPipeline(pipeline); p.setBindGroup(0, group); p.draw(3); p.end();
    const buffer = device.createBuffer({ size: 1024, usage: B.COPY_DST | B.MAP_READ });
    e.copyTextureToBuffer({ texture, mipLevel, origin: [0, 0, layer] }, { buffer, bytesPerRow: 256 }, extent);
    device.queue.submit([e.finish()]);
    await buffer.mapAsync(M.READ);
    const texel = Array.from(new Uint8Array(buffer.getMappedRange()).subarray(0, 4));
    console.log('  first texel: ' + texel);
    assert.deepEqual(texel, [30, 20, 10, 255]);
  });
}
async function depthCase(format, hasStencil, hasDepth = true, attached = true) {
  const device = await open();
  await scoped(device, format, async () => {
    const ds = device.createTexture({ size: [4, 4], format, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    const view = ds.createView();
    let e = device.createCommandEncoder();
    e.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view,
      ...(hasDepth ? { depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.25 } : {}),
      ...(hasStencil ? { stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 7 } : {}) } }).end();
    device.queue.submit([e.finish()]);
    const module = device.createShaderModule({ code: `
      ${hasDepth ? '@group(0) @binding(0) var depth: texture_depth_2d;' : ''}
      ${hasStencil ? '@group(0) @binding(1) var stencil: texture_2d<u32>;' : ''}
      ${full}
      @fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f { let c = vec2i(at.xy);
        return vec4f(${hasDepth ? 'textureLoad(depth, c, 0)' : '0.25'}, ${hasStencil ? 'f32(textureLoad(stencil, c, 0).r)' : '7.0'}, 0.0, 1.0); }` });
    const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba32float' }] },
      ...(attached ? { depthStencil: { format, ...(hasDepth ? { depthWriteEnabled: false, depthCompare: 'always' } : {}) } } : {}) });
    const color = device.createTexture({ size: [4, 4], format: 'rgba32float', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
    const entries = [];
    if (hasDepth) entries.push({ binding: 0, resource: ds.createView({ aspect: 'depth-only' }) });
    if (hasStencil) entries.push({ binding: 1, resource: ds.createView({ aspect: 'stencil-only' }) });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
    e = device.createCommandEncoder();
    const p = e.beginRenderPass({ colorAttachments: [{ view: color.createView(), loadOp: 'clear', storeOp: 'store' }],
      ...(attached ? { depthStencilAttachment: { view, ...(hasDepth ? { depthReadOnly: true } : {}), ...(hasStencil ? { stencilReadOnly: true } : {}) } } : {}) });
    p.setPipeline(pipeline); p.setBindGroup(0, group); p.draw(3); p.end();
    device.queue.submit([e.finish()]);
    const texels = new Float32Array((await bytesOf(device, color, [4, 4])).buffer);
    const got = [...new Set(Array.from({ length: 16 }, (_, i) => Array.from(texels.subarray((i >> 2) * 64 + (i & 3) * 4, (i >> 2) * 64 + (i & 3) * 4 + 4)).join(',')))];
    console.log('  distinct texels: ' + got.join(' | '));
    assert.deepEqual(got, ['0.25,7,0,1']);
  });
}
try { await operations[name](); if (name !== 'info') console.log(`WORKS ${name}`); process.exit(0); }
catch (error) { console.log(`FAILS ${name}: ${String(error.message).split('\n')[0]}`); process.exit(1); }
