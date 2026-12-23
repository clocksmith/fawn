// Exact pixels of render pipelines and passes, worked out from the WebGPU spec. Run it as metal-driver.test.js says.
// Most shaders are hand-written Metal, because the WGSL compiler has no textures and few stage inputs yet.
import assert from 'node:assert/strict';
import { buildRenderPipeline } from './metal-render-pipeline.js';
import { C, createBuffer, createTexture, createView, readBytes, run, runMetal, submit, withDriver } from './tests/metal-fixture.js';
import { createWGSLModule, reflectWGSL } from './wgsl.js';

const HEADER = '#include <metal_stdlib>\nusing namespace metal;\n';
const FULL = 'vertex float4 doe_v(uint i [[vertex_id]]) { return float4(i == 1 ? 3 : -1, i == 2 ? 3 : -1, 0.5, 1); }';
const WHITE = 'fragment float4 doe_f() { return float4(1); }';
const NO_BLEND = { format: 'rgba8unorm', writeMask: 15, blend: null };
const KEEP = Object.freeze({ compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' });
const PRIMITIVE = Object.freeze({ topology: 'triangle-list', stripIndexFormat: null, frontFace: 'ccw', cullMode: 'none', unclippedDepth: false });
const depthState = (rest) => ({ format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always', stencilFront: KEEP, stencilBack: KEEP,
  stencilReadMask: 0xffffffff, stencilWriteMask: 0xffffffff, depthBias: 0, depthBiasSlopeScale: 0, depthBiasClamp: 0, ...rest });

function pipeline(driver, { vertex = FULL, fragment = WHITE, buffers = [], targets = [NO_BLEND], primitive = {}, depthStencil = null, multisample = {}, layouts = [] }) {
  const compile = (source, name) => ({ handle: driver.functions.source(HEADER + source, name), usesBufferSizes: false });
  return buildRenderPipeline(driver, { layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: layouts, immediateSize: 0 }),
    vertex: { buffers }, primitive: { ...PRIMITIVE, ...primitive }, depthStencil, multisample: { count: 1, mask: 0xffffffff, alphaToCoverageEnabled: false, ...multisample },
    fragment: fragment && { targets } }, { vertex: compile(vertex, 'doe_v'), fragment: fragment && compile(fragment, 'doe_f') });
}

const color = (view, rest = {}) => ({ view, depthSlice: 0, resolveTarget: null, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0], ...rest });
const depth = (view, rest = {}) => ({ view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1, depthReadOnly: false,
  stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 0, stencilReadOnly: false, ...rest });
const pass = (colorAttachments, rest = {}) => ({ label: '', width: 4, height: 4, sampleCount: 1, colorAttachments, depthStencilAttachment: null,
  timestampWrites: null, occlusionQuerySet: null, occlusionQueries: [], bindGroups: [], buffers: [], ...rest });
const render = (driver, description, ...commands) => submit(driver, C.BEGIN_RENDER_PASS, description, ...commands, C.END_RENDER_PASS);

/** Tight bytes of one mip of a color texture. */
async function pixels(driver, texture, [width, height, layers = 1] = [texture.width, texture.height], mipLevel = 0) {
  const row = width * texture.info.bytes, buffer = createBuffer(driver, 256 * height * layers);
  submit(driver, C.COPY_TEXTURE_TO_BUFFER, { texture, mipLevel, aspect: 'all', x: 0, y: 0, z: 0, width, height, depth: layers, buffer, offset: 0,
    bytesPerRow: 256, rowsPerImage: height });
  const bytes = await readBytes(driver, buffer, 256 * height * layers);
  return Uint8Array.from(Array.from({ length: height * layers }, (_, y) => [...bytes.subarray(y * 256, y * 256 + row)]).flat());
}
/** Which RGBA8 pixels have red, drawn as rows of # and dots. */
const picture = (bytes, width) => Array.from({ length: bytes.length / 4 / width }, (_, y) =>
  Array.from({ length: width }, (_, x) => (bytes[(y * width + x) * 4] ? '#' : '.')).join(''));
const floatBuffer = (driver, ...values) => {
  const buffer = createBuffer(driver, values.length * 4);
  driver.writeBuffer(buffer, 0, new Uint8Array(Float32Array.from(values).buffer));
  return buffer;
};
const target = (driver, size = [4, 4], format = 'rgba8unorm', rest = {}) => {
  const texture = createTexture(driver, format, size, { usage: 0x17, ...rest });
  return { texture, view: createView(driver, texture) };
};

run('a WGSL triangle, viewport, scissor, and exact clears', async () => {
  await withDriver(async (driver) => {
    const module = createWGSLModule(`@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
      if (i == 0u) { return vec4f(-1.0, -1.0, 0.0, 1.0); } if (i == 1u) { return vec4f(3.0, -1.0, 0.0, 1.0); } return vec4f(-1.0, 3.0, 0.0, 1.0); }
      @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0, 0.0, 0.2, 1.0); }`);
    const stage = (name, entryPoint) => {
      const result = { stage: name, module, entryPoint, constants: Object.create(null) };
      return { ...result, reflection: reflectWGSL(module, result) };
    };
    const triangle = driver.createRenderPipeline({ label: '', layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: [], immediateSize: 0 }),
      vertex: { stage: stage('vertex', 'vs'), buffers: [] }, primitive: PRIMITIVE, depthStencil: null,
      multisample: { count: 1, mask: 0xffffffff, alphaToCoverageEnabled: false }, fragment: { stage: stage('fragment', 'fs'), targets: [NO_BLEND] } });
    const { texture, view } = target(driver);
    render(driver, pass([color(view, { clearValue: [0, 1, 0, 1] })]), C.SET_RENDER_PIPELINE, triangle, C.SET_VIEWPORT, 1, 0, 3, 4, 0, 1,
      C.SET_SCISSOR_RECT, 0, 1, 3, 2, C.DRAW, 3, 1, 0, 0, C.SET_SCISSOR_RECT, 0, 0, 0, 4, C.DRAW, 3, 1, 0, 0,
      C.SET_SCISSOR_RECT, 0, 0, 4, 4, C.SET_VIEWPORT, 0, 0, 0, 0, 0, 1, C.DRAW, 3, 1, 0, 0);
    const bytes = await pixels(driver, texture);
    assert.deepEqual(picture(bytes, 4), ['....', '.##.', '.##.', '....']);
    assert.deepEqual([...bytes.subarray(0, 4), ...bytes.subarray(20, 24)], [0, 255, 0, 255, 255, 0, 51, 255]);
    for (const [format, clearValue, Type, expected] of [['r32uint', [4294967295, 0, 0, 0], Uint32Array, [4294967295]],
      ['rg32sint', [-2147483648, 16777217, 0, 0], Int32Array, [-2147483648, 16777217]], ['rgba32float', [0.1, -2, 1e30, 0], Float32Array, [Math.fround(0.1), -2, Math.fround(1e30), 0]]]) {
      const exact = target(driver, [1, 1], format);
      render(driver, pass([color(exact.view, { clearValue })], { width: 1, height: 1 }));
      assert.deepEqual([...new Type((await pixels(driver, exact.texture)).buffer)], expected, format);
    }
  });
});

run('vertex, instance and zero-stride buffers, index formats, restarts and out-of-range indices', async () => {
  await withDriver(async (driver) => {
    // One pixel-sized quad per instance, at the pixel its instance attribute names. The zero-stride buffer gives the color.
    const quad = pipeline(driver, { vertex: `struct In { float2 corner [[attribute(0)]]; float2 pixel [[attribute(1)]]; float4 color [[attribute(2)]]; };
      struct Out { float4 position [[position]]; float4 color; };
      vertex Out doe_v(In in [[stage_in]]) { float2 at = (in.pixel + in.corner) / 2 - 1; return {float4(at.x, -at.y, 0, 1), in.color}; }`,
    fragment: 'struct Out { float4 position [[position]]; float4 color; }; fragment float4 doe_f(Out in [[stage_in]]) { return in.color; }',
    buffers: [{ arrayStride: 8, stepMode: 'vertex', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }, null,
      { arrayStride: 8, stepMode: 'instance', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 1 }] },
      { arrayStride: 0, stepMode: 'vertex', attributes: [{ format: 'unorm8x4', offset: 4, shaderLocation: 2 }] }] });
    const corners = floatBuffer(driver, 9, 9, 0, 0, 1, 0, 0, 1, 1, 1), at = floatBuffer(driver, 0, 0, 3, 1, 2, 3), tint = createBuffer(driver, 8);
    driver.writeBuffer(tint, 0, Uint8Array.of(9, 9, 9, 9, 255, 0, 102, 255));
    const indices = createBuffer(driver, 64);
    driver.writeBuffer(indices, 0, new Uint8Array(Uint16Array.of(0, 1, 2, 2, 1, 3, 7, 0).buffer));
    driver.writeBuffer(indices, 32, new Uint8Array(Uint32Array.of(1, 2, 3, 3, 2, 4).buffer));
    const { texture, view } = target(driver), setup = [C.SET_RENDER_PIPELINE, quad, C.SET_VERTEX_BUFFER, 0, corners, 0, 40, C.SET_VERTEX_BUFFER, 2, at, 0, 24, C.SET_VERTEX_BUFFER, 3, tint, 0, 8];
    render(driver, pass([color(view)]), ...setup, C.SET_INDEX_BUFFER, indices, 'uint16', 0, 16, C.DRAW_INDEXED, 6, 1, 0, 1, 0,
      C.SET_INDEX_BUFFER, indices, 'uint32', 32, 24, C.DRAW_INDEXED, 6, 2, 0, 0, 1);
    let bytes = await pixels(driver, texture);
    assert.deepEqual(picture(bytes, 4), ['#...', '...#', '....', '..#.']);
    assert.deepEqual([...bytes.subarray(0, 4)], [255, 0, 102, 255]);
    // Index 7 is outside the five vertices, and so is index 4 with base vertex 1.
    render(driver, pass([color(view)]), ...setup, C.SET_INDEX_BUFFER, indices, 'uint16', 0, 16, C.DRAW_INDEXED, 3, 1, 4, 1, 0,
      C.SET_INDEX_BUFFER, indices, 'uint32', 32, 24, C.DRAW_INDEXED, 6, 1, 0, 1, 0);
    bytes = await pixels(driver, texture);
    assert.deepEqual(picture(bytes, 4), ['....', '....', '....', '....']);
    // 0xffff restarts a strip, so two separate triangles leave the middle columns empty.
    const strip = pipeline(driver, { vertex: 'struct In { float2 p [[attribute(0)]]; }; vertex float4 doe_v(In in [[stage_in]]) { return float4(in.p, 0, 1); }',
      buffers: [{ arrayStride: 8, stepMode: 'vertex', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }], primitive: { topology: 'triangle-strip', stripIndexFormat: 'uint16' } });
    const ends = floatBuffer(driver, -1, 1, -0.5, 1, -1, -7, 0.5, 1, 1, 1, 1, -7);
    driver.writeBuffer(indices, 0, new Uint8Array(Uint16Array.of(0, 1, 2, 0xffff, 3, 4, 5, 0).buffer));
    render(driver, pass([color(view)]), C.SET_RENDER_PIPELINE, strip, C.SET_VERTEX_BUFFER, 0, ends, 0, 48, C.SET_INDEX_BUFFER, indices, 'uint16', 0, 16, C.DRAW_INDEXED, 7, 1, 0, 0, 0);
    assert.deepEqual(picture(await pixels(driver, texture), 4), ['#..#', '#..#', '#..#', '#..#']);
  });
});

run('blending, blend constant and write masks', async () => {
  await withDriver(async (driver) => {
    const { texture, view } = target(driver, [1, 1]);
    const draw = async (targetState, commands = []) => {
      const blended = pipeline(driver, { fragment: 'fragment float4 doe_f() { return float4(0.4, 0.2, 1, 0.2); }', targets: [{ ...NO_BLEND, ...targetState }] });
      render(driver, pass([color(view, { clearValue: [0.2, 0.6, 0.4, 1] })], { width: 1, height: 1 }), C.SET_RENDER_PIPELINE, blended, ...commands, C.DRAW, 3, 1, 0, 0);
      return [...await pixels(driver, texture)];
    };
    const add = (srcFactor, dstFactor, operation = 'add') => ({ operation, srcFactor, dstFactor });
    assert.deepEqual(await draw({ writeMask: 0b0101 }), [102, 153, 255, 255]); // red and blue only
    assert.deepEqual(await draw({ blend: { color: add('one', 'one'), alpha: add('zero', 'one') } }), [153, 204, 255, 255]);
    // 0.2 * source + 0.8 * destination.
    assert.deepEqual(await draw({ blend: { color: add('src-alpha', 'one-minus-src-alpha'), alpha: add('one', 'zero') } }), [61, 133, 133, 51]);
    assert.deepEqual(await draw({ blend: { color: add('constant', 'zero'), alpha: add('constant', 'zero') } }, [C.SET_BLEND_CONSTANT, 1, 0.5, 0, 1]), [102, 26, 0, 51]);
    assert.deepEqual(await draw({ blend: { color: add('one', 'one', 'max'), alpha: add('one', 'one', 'min') } }), [102, 153, 255, 51]);
    assert.deepEqual(await draw({ blend: { color: add('one', 'one', 'reverse-subtract'), alpha: add('zero', 'one') } }), [0, 102, 0, 255]);
  });
});

run('depth and stencil tests, and a read-only attachment that the shader also reads', async () => {
  await withDriver(async (driver) => {
    const { texture, view } = target(driver), ds = createTexture(driver, 'depth24plus-stencil8', [4, 4], { usage: 0x17 }), dsView = createView(driver, ds);
    const quadAt = (z, rest) => pipeline(driver, { vertex: `vertex float4 doe_v(uint i [[vertex_id]]) { return float4(i == 1 ? 3 : -1, i == 2 ? 3 : -1, ${z}, 1); }`,
      depthStencil: depthState({ format: 'depth24plus-stencil8', ...rest }) });
    const mark = quadAt(0.25, { depthWriteEnabled: true, depthCompare: 'less', stencilFront: { ...KEEP, passOp: 'replace' }, stencilBack: { ...KEEP, passOp: 'replace' } });
    const farther = quadAt(0.5, { depthCompare: 'less' }), equal = quadAt(0.75, { stencilFront: { ...KEEP, compare: 'equal' }, stencilBack: { ...KEEP, compare: 'equal' } });
    render(driver, pass([color(view)], { depthStencilAttachment: depth(dsView) }), C.SET_STENCIL_REFERENCE, 5, C.SET_SCISSOR_RECT, 1, 1, 2, 2, C.SET_RENDER_PIPELINE, mark, C.DRAW, 3, 1, 0, 0);
    render(driver, pass([color(view)], { depthStencilAttachment: depth(dsView, { depthLoadOp: 'load', stencilLoadOp: 'load' }) }), C.SET_RENDER_PIPELINE, farther, C.DRAW, 3, 1, 0, 0);
    assert.deepEqual(picture(await pixels(driver, texture), 4), ['####', '#..#', '#..#', '####']); // 0.5 < 0.25 fails
    render(driver, pass([color(view)], { depthStencilAttachment: depth(dsView, { depthLoadOp: 'load', stencilLoadOp: 'load' }) }), C.SET_STENCIL_REFERENCE, 5, C.SET_RENDER_PIPELINE, equal, C.DRAW, 3, 1, 0, 0);
    assert.deepEqual(picture(await pixels(driver, texture), 4), ['....', '.##.', '.##.', '....']);

    // The depth buffer holds 0.25 in the middle and 1 around it. The stencil holds 5 and 0.
    const layout = driver.createBindGroupLayout({ label: '', entries: [0, 1].map((binding) => ({ binding, visibility: 2, kind: 'texture', sampleType: 'depth', viewDimension: '2d', multisampled: false })) });
    const reader = pipeline(driver, { layouts: [layout], targets: [{ format: 'rgba32float', writeMask: 15, blend: null }], depthStencil: depthState({ format: 'depth24plus-stencil8' }),
      fragment: `fragment float4 doe_f(float4 at [[position]], depth2d<float> d [[texture(0)]], texture2d<uint> s [[texture(1)]]) {
        return float4(d.read(uint2(at.xy)), s.read(uint2(at.xy)).r, 0, 1); }` });
    const group = driver.createBindGroup({ label: '', layout, entries: [['depth24plus', 'depth-only'], ['stencil8', 'stencil-only']].map(([format, aspect], binding) =>
      ({ binding, buffer: null, offset: 0, size: 0, sampler: null, view: createView(driver, ds, { format, aspect }) })) });
    const wide = target(driver, [4, 4], 'rgba32float');
    const readOnly = depth(dsView, { depthReadOnly: true, stencilReadOnly: true, depthLoadOp: null, depthStoreOp: null, stencilLoadOp: null, stencilStoreOp: null });
    render(driver, pass([color(wide.view)], { depthStencilAttachment: readOnly, bindGroups: [group] }), C.SET_RENDER_PIPELINE, reader, C.SET_BIND_GROUP, 0, group, 0, C.DRAW, 3, 1, 0, 0);
    const values = new Float32Array((await pixels(driver, wide.texture)).buffer), texel = (x, y) => [...values.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];
    assert.deepEqual([texel(0, 0), texel(1, 1), texel(3, 2)], [[1, 0, 0, 1], [0.25, 5, 0, 1], [1, 0, 0, 1]]);
  });
});

run('multisampling: coverage, resolve, and a sample mask with and without a fragment stage', async () => {
  await withDriver(async (driver) => {
    const many = createTexture(driver, 'rgba8unorm', [2, 1], { sampleCount: 4, usage: 0x14 }), manyView = createView(driver, many), one = target(driver, [2, 1]);
    const half = pipeline(driver, { multisample: { count: 4 }, fragment: 'struct Out { float4 c [[color(0)]]; uint m [[sample_mask]]; }; fragment Out doe_f(float4 at [[position]]) { return {float4(1), at.x < 1 ? 1u : 15u}; }' });
    render(driver, pass([color(manyView, { resolveTarget: one.view, storeOp: 'discard' })], { width: 2, height: 1, sampleCount: 4 }), C.SET_RENDER_PIPELINE, half, C.DRAW, 3, 1, 0, 0);
    assert.deepEqual([...await pixels(driver, one.texture)], [64, 64, 64, 64, 255, 255, 255, 255]); // one sample of four, then all
    const out = createBuffer(driver, 32), samples = async (texture, view) => {
      runMetal(driver, `device float *o [[buffer(0)]], ${texture.info.hasDepth ? 'depth2d_ms' : 'texture2d_ms'}<float> t [[texture(0)]]) {
        for (uint i = 0; i < 4; i++) o[i] = t.read(uint2(0), i)${texture.info.hasDepth ? '' : '.r'}; }`, [{ kind: 'buffer', buffer: out }, { kind: 'texture', view }]);
      return [...new Float32Array((await readBytes(driver, out, 16)).buffer)];
    };
    assert.deepEqual(await samples(many, manyView), [0, 0, 0, 0], 'discarded samples read as zero');

    const deep = createTexture(driver, 'depth32float', [1, 1], { sampleCount: 4, usage: 0x14 }), deepView = createView(driver, deep);
    const { functions } = driver, vertexOnly = { stage: 'vertex' }, get = functions.get;
    functions.get = () => ({ handle: functions.source(HEADER + FULL, 'doe_v'), usesBufferSizes: false });
    const layout = driver.createPipelineLayout({ label: '', bindGroupLayouts: [], immediateSize: 0 });
    for (const [mask, expected] of [[0b0101, [0.5, 1, 0.5, 1]], [0xffffffff, [0.5, 0.5, 0.5, 0.5]], [0, [1, 1, 1, 1]]]) {
      const masked = driver.createRenderPipeline({ label: '', layout, vertex: { stage: vertexOnly, buffers: [] }, primitive: PRIMITIVE, fragment: null,
        depthStencil: depthState({ depthWriteEnabled: true }), multisample: { count: 4, mask, alphaToCoverageEnabled: false } });
      render(driver, pass([], { width: 1, height: 1, sampleCount: 4, depthStencilAttachment: depth(deepView) }), C.SET_RENDER_PIPELINE, masked, C.DRAW, 3, 1, 0, 0);
      assert.deepEqual(await samples(deep, deepView), expected, `mask ${mask}`);
    }
    functions.get = get;
  });
});

run('slices of a 3D texture', async () => {
  await withDriver(async (driver) => {
    const volume = createTexture(driver, 'rgba8unorm', [4, 2, 4], { dimension: '3d', mipLevelCount: 2, usage: 0x17 });
    const mip = (baseMipLevel) => createView(driver, volume, { baseMipLevel, mipLevelCount: 1 });
    const two = pipeline(driver, { targets: [NO_BLEND, NO_BLEND], fragment: 'struct Out { float4 a [[color(0)]]; float4 b [[color(1)]]; }; fragment Out doe_f() { return {float4(1), float4(0, 0, 1, 1)}; }' });
    render(driver, pass([color(mip(0), { depthSlice: 1 }), color(mip(0), { depthSlice: 3 })], { width: 4, height: 2 }), C.SET_RENDER_PIPELINE, two, C.DRAW, 3, 1, 0, 0);
    render(driver, pass([color(mip(1), { depthSlice: 1, clearValue: [0, 1, 0, 1] })], { width: 2, height: 1 }));
    const first = await pixels(driver, volume, [4, 2, 4]), second = await pixels(driver, volume, [2, 1, 2], 1);
    assert.deepEqual([0, 1, 2, 3].map((z) => [...first.subarray(z * 32, z * 32 + 4)]), [[0, 0, 0, 0], [255, 255, 255, 255], [0, 0, 0, 0], [0, 0, 255, 255]]);
    assert.deepEqual([0, 1].map((z) => [...second.subarray(z * 8, z * 8 + 4)]), [[0, 0, 0, 0], [0, 255, 0, 255]]);
    render(driver, pass([color(mip(0), { depthSlice: 1, loadOp: 'load', storeOp: 'discard' })], { width: 4, height: 2 }));
    const discarded = await pixels(driver, volume, [4, 2, 4]);
    assert.deepEqual([1, 3].map((z) => [...discarded.subarray(z * 32, z * 32 + 4)]), [[0, 0, 0, 0], [0, 0, 255, 255]]);
  });
});

run('a point list covers one pixel per point', async () => {
  await withDriver(async (driver) => {
    const points = floatBuffer(driver, ...[[0, 0], [3, 1], [7, 3], [5, 2]].flatMap(([x, y]) => [-1 + (x + 0.5) / 4, 1 - (y + 0.5) / 2]));
    const draw = async (vertex) => {
      const { texture, view } = target(driver, [8, 4]);
      const state = pipeline(driver, { vertex: `struct In { float2 p [[attribute(0)]]; };\n${vertex}`, primitive: { topology: 'point-list' },
        buffers: [{ arrayStride: 8, stepMode: 'vertex', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }] });
      render(driver, pass([color(view)], { width: 8, height: 4 }), C.SET_RENDER_PIPELINE, state, C.SET_VERTEX_BUFFER, 0, points, 0, 32, C.DRAW, 4, 1, 0, 0);
      return picture(await pixels(driver, texture), 8);
    };
    assert.deepEqual(await draw('struct Out { float4 p [[position]]; float size [[point_size]]; }; vertex Out doe_v(In in [[stage_in]]) { return {float4(in.p, 0, 1), 1}; }'),
      ['#.......', '...#....', '.....#..', '.......#']);
    console.log(`# points without point_size: ${(await draw('vertex float4 doe_v(In in [[stage_in]]) { return float4(in.p, 0, 1); }')).join(' ')}`);
  });
});

run('indirect draws, bundles and occlusion queries', async () => {
  await withDriver(async (driver) => {
    const { texture, view } = target(driver), white = pipeline(driver, {}), args = createBuffer(driver, 64), indices = createBuffer(driver, 16);
    driver.writeBuffer(args, 0, new Uint8Array(Uint32Array.of(3, 1, 0, 0, 3, 1, 1, 0, 0, 0, 1, 0, 0).buffer));
    driver.writeBuffer(indices, 0, new Uint8Array(Uint16Array.of(9, 0, 1, 2, 0, 0, 0, 0).buffer));
    const bundle = { commands: [C.SET_RENDER_PIPELINE, white, C.DRAW_INDIRECT, args, 0], bindGroups: [], buffers: [args], native: null };
    render(driver, pass([color(view)], { buffers: [args, indices] }), C.SET_SCISSOR_RECT, 0, 0, 2, 4, C.EXECUTE_BUNDLE, bundle, C.SET_SCISSOR_RECT, 3, 0, 1, 1,
      C.SET_RENDER_PIPELINE, white, C.SET_INDEX_BUFFER, indices, 'uint16', 0, 16, C.DRAW_INDEXED_INDIRECT, args, 16);
    assert.deepEqual(picture(await pixels(driver, texture), 4), ['##.#', '##..', '##..', '##..']);

    const set = driver.createQuerySet({ label: '', type: 'occlusion', count: 6 }), out = createBuffer(driver, 48);
    const query = (index, ...draws) => [C.BEGIN_OCCLUSION_QUERY, index, ...draws, C.END_OCCLUSION_QUERY], draw = [C.DRAW, 3, 1, 0, 0];
    const queried = (occlusionQueries, ...commands) => render(driver, pass([color(view)], { occlusionQuerySet: set, occlusionQueries }), C.SET_RENDER_PIPELINE, white, ...commands);
    const results = async () => {
      submit(driver, C.RESOLVE_QUERY_SET, set, 0, 6, out, 0);
      return [...new BigUint64Array((await readBytes(driver, out, 48)).buffer)].map((value) => value !== 0n);
    };
    assert.deepEqual(await results(), [false, false, false, false, false, false]);
    queried([1, 3, 4], ...query(1, ...draw), ...query(3), ...query(4, ...draw, C.SET_SCISSOR_RECT, 0, 0, 0, 0, ...draw), C.SET_SCISSOR_RECT, 0, 0, 4, 4, ...draw);
    assert.deepEqual(await results(), [false, true, false, false, true, false]);
    // A later pass on the same set keeps results it does not name, and clears a query that draws nothing.
    queried([0, 4], ...query(0, ...draw), ...query(4));
    assert.deepEqual(await results(), [true, true, false, false, false, false]);
  });
});
