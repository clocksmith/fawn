// Exact pixels of D3D12 render pipelines and passes. Expected values are worked out from the WebGPU spec.
import assert from 'node:assert/strict';
import { C, bufferOf, createBuffer, createTexture, createView, readBytes, submit } from './d3d12-fixture.js';
import { FIRST, FRAGMENT, KEEP, NO_BLEND, bind, bufferWith, color, depth, depthState, evaluate, pass, picture, pipeline, pixels, render, target } from './d3d12-hlsl.js';

const FULL_DRAW = Object.freeze([C.DRAW, 3, 1, 0, 0]);
const vertexBuffer = (arrayStride, format, shaderLocation = 0, rest = {}) => ({ arrayStride, stepMode: 'vertex', attributes: [{ format, offset: 0, shaderLocation }], ...rest });
const POSITION = Object.freeze({ vertex: 'float4 main(float2 p : TEXCOORD0) : SV_Position { return float4(p, 0, 1); }', buffers: [vertexBuffer(8, 'float32x2')] });

async function vertexInputs(driver) {
  // One pixel-sized quad per instance, at the pixel its instance attribute names. The zero-stride buffer gives the color.
  const quad = pipeline(driver, { vertex: `struct In { float2 corner : TEXCOORD0; float2 pixel : TEXCOORD1; float4 color : TEXCOORD2; };
    struct Out { float4 position : SV_Position; float4 color : TEXCOORD0; };
    Out main(In v) { Out o; float2 at = (v.pixel + v.corner) / 2 - 1; o.position = float4(at.x, -at.y, 0, 1); o.color = v.color; return o; }`,
  fragment: 'float4 main(float4 at : SV_Position, float4 color : TEXCOORD0) : SV_Target0 { return color; }',
  buffers: [vertexBuffer(8, 'float32x2'), null, vertexBuffer(8, 'float32x2', 1, { stepMode: 'instance' }),
    { arrayStride: 0, stepMode: 'vertex', attributes: [{ format: 'unorm8x4', offset: 4, shaderLocation: 2 }] }] });
  const corners = bufferWith(driver, Float32Array.of(9, 9, 0, 0, 1, 0, 0, 1, 1, 1)), at = bufferWith(driver, Float32Array.of(0, 0, 3, 1, 2, 3));
  const tint = bufferWith(driver, Uint8Array.of(9, 9, 9, 9, 255, 0, 102, 255)), short = bufferWith(driver, Uint16Array.of(0, 1, 2, 2, 1, 3, 7, 0));
  const long = bufferWith(driver, Uint32Array.of(77, 1, 2, 3, 3, 2, 4)), { texture, view } = target(driver);
  const setup = [C.SET_RENDER_PIPELINE, quad, C.SET_VERTEX_BUFFER, 0, corners, 0, 40, C.SET_VERTEX_BUFFER, 2, at, 0, 24, C.SET_VERTEX_BUFFER, 3, tint, 0, 8];
  const buffers = [corners, at, tint, short, long];
  render(driver, pass([color(view)], { buffers }), ...setup, C.SET_INDEX_BUFFER, short, 'uint16', 0, 16, C.DRAW_INDEXED, 6, 1, 0, 1, 0,
    C.SET_INDEX_BUFFER, long, 'uint32', 4, 24, C.DRAW_INDEXED, 6, 2, 0, 0, 1);
  const bytes = await pixels(driver, texture);
  assert.deepEqual(picture(bytes, 4), ['#...', '...#', '....', '..#.']);
  assert.deepEqual([...bytes.subarray(0, 4)], [255, 0, 102, 255]);
  // Index 7 plus base vertex 1 is outside the buffer. WebGPU allows zeros there, so only the first pixel may change.
  render(driver, pass([color(view)], { buffers }), ...setup, C.SET_INDEX_BUFFER, short, 'uint16', 0, 16, C.DRAW_INDEXED, 3, 1, 4, 1, 0);
  assert.deepEqual(picture((await pixels(driver, texture)).fill(0, 0, 4), 4), ['....', '....', '....', '....']);
  // 0xffff restarts a strip, so two separate triangles leave the middle columns empty.
  const ends = bufferWith(driver, Float32Array.of(-1, 1, -0.5, 1, -1, -7, 0.5, 1, 1, 1, 1, -7)), cut = bufferWith(driver, Uint16Array.of(0, 1, 2, 0xffff, 3, 4, 5, 0));
  const strip = pipeline(driver, { ...POSITION, primitive: { topology: 'triangle-strip', stripIndexFormat: 'uint16' } });
  render(driver, pass([color(view)], { buffers: [ends, cut] }), C.SET_RENDER_PIPELINE, strip, C.SET_VERTEX_BUFFER, 0, ends, 0, 48, C.SET_INDEX_BUFFER, cut, 'uint16', 0, 16, C.DRAW_INDEXED, 7, 1, 0, 0, 0);
  assert.deepEqual(picture(await pixels(driver, texture), 4), ['#..#', '#..#', '#..#', '#..#']);
  // In a list 0xffff is an ordinary index.
  const many = new Float32Array(2 * 65536);
  many.set([-1, 3, -1, -1, 3, -1], 2 * 65533);
  const vertices = bufferWith(driver, many), last = bufferWith(driver, Uint16Array.of(65533, 65534, 65535, 0));
  render(driver, pass([color(view)], { buffers: [vertices, last] }), C.SET_RENDER_PIPELINE, pipeline(driver, POSITION), C.SET_VERTEX_BUFFER, 0, vertices, 0, vertices.size,
    C.SET_INDEX_BUFFER, last, 'uint16', 0, 8, C.DRAW_INDEXED, 3, 1, 0, 0, 0);
  assert.deepEqual(picture(await pixels(driver, texture), 4), ['####', '####', '####', '####']);
}

async function blending(driver) {
  const { texture, view } = target(driver, [1, 1]), add = (srcFactor, dstFactor, operation = 'add') => ({ operation, srcFactor, dstFactor });
  // The source is (0.4, 0.2, 1, 0.2) over (0.2, 0.6, 0.4, 1), which 8 bits hold exactly.
  for (const [state, expected, commands = []] of [
    [{ writeMask: 0b0101 }, [102, 153, 255, 255]], // red and blue only
    [{ blend: { color: add('one', 'one'), alpha: add('zero', 'one') } }, [153, 204, 255, 255]],
    [{ blend: { color: add('src-alpha', 'one-minus-src-alpha'), alpha: add('one', 'zero') } }, [61, 133, 133, 51]],
    [{ blend: { color: add('constant', 'zero'), alpha: add('constant', 'zero') } }, [102, 31, 0, 51], [C.SET_BLEND_CONSTANT, 1, 0.6, 0, 1]],
    [{ blend: { color: add('one', 'one', 'max'), alpha: add('one', 'one', 'min') } }, [102, 153, 255, 51]],
    [{ blend: { color: add('one', 'one', 'reverse-subtract'), alpha: add('zero', 'one') } }, [0, 102, 0, 255]],
    [{ blend: { color: add('src', 'zero'), alpha: add('src', 'zero') } }, [41, 10, 255, 10]], // each channel squared
    [{ blend: { color: add('dst', 'zero'), alpha: add('one-minus-src', 'zero') } }, [20, 31, 102, 41]],
  ]) {
    const blended = pipeline(driver, { fragment: 'float4 main() : SV_Target0 { return float4(0.4, 0.2, 1, 0.2); }', targets: [{ ...NO_BLEND, ...state }] });
    render(driver, pass([color(view, { clearValue: [0.2, 0.6, 0.4, 1] })], { width: 1, height: 1 }), C.SET_RENDER_PIPELINE, blended, ...commands, ...FULL_DRAW);
    assert.deepEqual([...await pixels(driver, texture)], expected, JSON.stringify(state));
  }
}

async function depthAndStencil(driver) {
  const format = 'depth24plus-stencil8', { texture, view } = target(driver), ds = target(driver, [4, 4], format);
  const quadAt = (z, rest) => pipeline(driver, { vertex: `float4 main(uint i : SV_VertexID) : SV_Position { return float4(i == 1 ? 3 : -1, i == 2 ? 3 : -1, ${z}, 1); }`,
    depthStencil: depthState({ format, ...rest }) });
  const both = (face) => ({ stencilFront: { ...KEEP, ...face }, stencilBack: { ...KEEP, ...face } }), load = { depthLoadOp: 'load', stencilLoadOp: 'load' };
  const mark = quadAt(0.25, { depthWriteEnabled: true, depthCompare: 'less', ...both({ passOp: 'replace' }) });
  render(driver, pass([color(view)], { depthStencilAttachment: depth(ds.view) }), C.SET_STENCIL_REFERENCE, 5, C.SET_SCISSOR_RECT, 1, 1, 2, 2, C.SET_RENDER_PIPELINE, mark, ...FULL_DRAW);
  render(driver, pass([color(view)], { depthStencilAttachment: depth(ds.view, load) }), C.SET_RENDER_PIPELINE, quadAt(0.5, { depthCompare: 'less' }), ...FULL_DRAW);
  assert.deepEqual(picture(await pixels(driver, texture), 4), ['####', '#..#', '#..#', '####']); // 0.5 < 0.25 fails
  render(driver, pass([color(view)], { depthStencilAttachment: depth(ds.view, load) }), C.SET_STENCIL_REFERENCE, 5, C.SET_RENDER_PIPELINE, quadAt(0.75, both({ compare: 'equal' })), ...FULL_DRAW);
  assert.deepEqual(picture(await pixels(driver, texture), 4), ['....', '.##.', '.##.', '....']);
  // The middle holds depth 0.25 and stencil 5, and the rest 1 and 0. The shader reads both while they are attached.
  const entries = [['depth24plus', 'depth-only'], ['stencil8', 'stencil-only']].map(([viewFormat, aspect]) => ({ kind: 'texture', view: createView(driver, ds.texture, { format: viewFormat, aspect }) }));
  const { layout, group } = bind(driver, entries, FRAGMENT), wide = target(driver, [4, 4], 'rgba32float');
  const reader = pipeline(driver, { layouts: [layout], targets: [{ ...NO_BLEND, format: 'rgba32float' }], depthStencil: depthState({ format }),
    fragment: `Texture2DArray<float> d : register(t0); Texture2DArray<uint> s : register(t1);
      float4 main(float4 at : SV_Position) : SV_Target0 { int4 p = int4(int2(at.xy), 0, 0); return float4(d.Load(p), s.Load(p), 0, 1); }` });
  const readOnly = depth(ds.view, { depthReadOnly: true, stencilReadOnly: true, depthLoadOp: null, depthStoreOp: null, stencilLoadOp: null, stencilStoreOp: null });
  render(driver, pass([color(wide.view)], { depthStencilAttachment: readOnly, bindGroups: [group] }), C.SET_RENDER_PIPELINE, reader, C.SET_BIND_GROUP, 0, group, 0, ...FULL_DRAW);
  const values = new Float32Array((await pixels(driver, wide.texture)).buffer), texel = (x, y) => [...values.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];
  assert.deepEqual([texel(0, 0), texel(1, 1), texel(3, 2)], [[1, 0, 0, 1], [0.25, 5, 0, 1], [1, 0, 0, 1]]);
}

const samplesOf = (driver, view) => evaluate(driver, { view, type: view.texture.info.hasDepth ? 'Texture2DMS<float>' : 'Texture2DMS<float4>' },
  [0, 1, 2, 3].map((i) => `t.Load(int2(1, 0), ${i})${view.texture.info.hasDepth ? '' : '.r'}`));

/** What a shader writes to frag_depth is clamped to the viewport's depth range, whatever clips the depth of the triangle. */
async function depthRange(driver) {
  const values = [-1, 0, 0.1, 0.9, 2], width = values.length, height = 3;
  const row = (y) => [C.SET_SCISSOR_RECT, 0, y, width, 1, ...FULL_DRAW], viewport = (near, far) => [C.SET_VIEWPORT, 0, 0, width, height, near, far];
  for (const unclippedDepth of [false, true]) {
    const { texture, view } = target(driver, [width, height], 'depth32float');
    const writer = pipeline(driver, { targets: [], primitive: { unclippedDepth }, depthStencil: depthState({ depthWriteEnabled: true }),
      fragment: `static const float values[${width}] = { ${values.join()} }; float main(float4 at : SV_Position) : SV_Depth { return values[uint(at.x)]; }` });
    render(driver, pass([], { width, height, depthStencilAttachment: depth(view) }), C.SET_RENDER_PIPELINE, writer,
      ...row(0), ...viewport(0.25, 0.75), ...row(1), ...viewport(0.5, 0.5), ...row(2));
    const stored = new Float32Array((await pixels(driver, texture, [width, height], 0, 'depth-only')).buffer);
    assert.deepEqual([0, 1, 2].map((y) => [...stored.subarray(y * width, (y + 1) * width)]),
      [[0, 0, Math.fround(0.1), Math.fround(0.9), 1], [0.25, 0.25, 0.25, 0.75, 0.75], Array(width).fill(0.5)], `unclippedDepth ${unclippedDepth}`);
  }
}

async function multisampling(driver) {
  const size = [2, 1], many = target(driver, size, 'rgba8unorm', { sampleCount: 4, usage: 0x14 }), one = target(driver, size), four = { width: 2, height: 1, sampleCount: 4 };
  const half = pipeline(driver, { multisample: { count: 4 }, fragment: `struct Out { float4 c : SV_Target0; uint m : SV_Coverage; };
    Out main(float4 at : SV_Position) { Out o; o.c = 1; o.m = at.x < 1 ? 1u : 15u; return o; }` });
  render(driver, pass([color(many.view, { resolveTarget: one.view, storeOp: 'discard' })], four), C.SET_RENDER_PIPELINE, half, ...FULL_DRAW);
  assert.deepEqual([...await pixels(driver, one.texture)], [64, 64, 64, 64, 255, 255, 255, 255]); // one sample of four, then all
  assert.deepEqual(await samplesOf(driver, many.view), [0, 0, 0, 0], 'discarded samples read as zero');

  const OWN = 'struct Out { float4 c : SV_Target0; uint m : SV_Coverage; }; Out main() { Out o; o.c = 1; o.m = 3; return o; }';
  const CLEAR = 'float4 main() : SV_Target0 { return float4(1, 1, 1, 0); }', alphaToCoverageEnabled = true;
  // The clear value is 51, so two drawn samples of four resolve to (2 * 255 + 2 * 51) / 4 = 153.
  for (const [mask, options, covered, resolved] of [[0b0101, {}, [1, 0, 1, 0], 153], [0b1000, {}, [0, 0, 0, 1], 102], [0b0110, { fragment: OWN }, [0, 1, 0, 0], 102],
    [0, {}, [0, 0, 0, 0], 51], [0xfffffff0, {}, [0, 0, 0, 0], 51], [0xffffffff, {}, [1, 1, 1, 1], 255], [0b0101, { alphaToCoverageEnabled }, [1, 0, 1, 0], 153],
    [0b0101, { fragment: CLEAR, alphaToCoverageEnabled }, [0, 0, 0, 0], 51]]) {
    const { fragment, ...rest } = options, state = pipeline(driver, { ...(fragment && { fragment }), multisample: { count: 4, mask, ...rest } }), what = `mask ${mask.toString(2)}`;
    render(driver, pass([color(many.view, { resolveTarget: one.view, clearValue: [0.2, 0.2, 0.2, 0.2] })], four), C.SET_RENDER_PIPELINE, state, ...FULL_DRAW);
    assert.deepEqual(await samplesOf(driver, many.view), covered.map((isDrawn) => (isDrawn ? 1 : Math.fround(0.2))), what);
    assert.equal((await pixels(driver, one.texture))[0], resolved, what);
  }
  const deep = target(driver, size, 'depth32float', { sampleCount: 4, usage: 0x14 });
  for (const [mask, expected] of [[0b0101, [0.5, 1, 0.5, 1]], [0b1000, [1, 1, 1, 0.5]], [0xffffffff, [0.5, 0.5, 0.5, 0.5]], [0, [1, 1, 1, 1]]]) {
    const state = pipeline(driver, { fragment: null, multisample: { count: 4, mask }, depthStencil: depthState({ depthWriteEnabled: true }) });
    render(driver, pass([], { ...four, depthStencilAttachment: depth(deep.view) }), C.SET_RENDER_PIPELINE, state, ...FULL_DRAW);
    assert.deepEqual(await samplesOf(driver, deep.view), expected, `mask ${mask.toString(2)} without a fragment stage`);
  }
  for (const [mask, expected] of [[0xfffffffe, 0], [1, 255]]) { // with one sample the mask has one bit
    render(driver, pass([color(one.view)], { width: 2, height: 1 }), C.SET_RENDER_PIPELINE, pipeline(driver, { multisample: { mask } }), ...FULL_DRAW);
    assert.equal((await pixels(driver, one.texture))[0], expected, `mask ${mask} with one sample`);
  }
}

async function volumeSlices(driver) {
  const volume = createTexture(driver, 'rgba8unorm', [4, 2, 4], { dimension: '3d', mipLevelCount: 2, usage: 0x17 });
  const mip = (baseMipLevel) => createView(driver, volume, { baseMipLevel, mipLevelCount: 1 }), first = (bytes, stride, ...slices) => slices.map((z) => [...bytes.subarray(z * stride, z * stride + 4)]);
  const two = pipeline(driver, { targets: [NO_BLEND, NO_BLEND], fragment: `struct Out { float4 a : SV_Target0; float4 b : SV_Target1; };
    Out main() { Out o; o.a = 1; o.b = float4(0, 0, 1, 1); return o; }` });
  render(driver, pass([color(mip(0), { depthSlice: 1 }), color(mip(0), { depthSlice: 3 })], { width: 4, height: 2 }), C.SET_RENDER_PIPELINE, two, ...FULL_DRAW);
  render(driver, pass([color(mip(1), { depthSlice: 1, clearValue: [0, 1, 0, 1] })], { width: 2, height: 1 }));
  assert.deepEqual(first(await pixels(driver, volume, [4, 2, 4]), 32, 0, 1, 2, 3), [[0, 0, 0, 0], [255, 255, 255, 255], [0, 0, 0, 0], [0, 0, 255, 255]]);
  assert.deepEqual(first(await pixels(driver, volume, [2, 1, 2], 1), 8, 0, 1), [[0, 0, 0, 0], [0, 255, 0, 255]]);
  render(driver, pass([color(mip(0), { depthSlice: 1, loadOp: 'load', storeOp: 'discard' })], { width: 4, height: 2 }));
  assert.deepEqual(first(await pixels(driver, volume, [4, 2, 4]), 32, 1, 3), [[0, 0, 0, 0], [0, 0, 255, 255]]);
}

async function pointsAndLines(driver) {
  const place = ([x, y]) => [-1 + (x + 0.5) / 4, 1 - (y + 0.5) / 2], draw = async (topology, ...points) => {
    const { texture, view } = target(driver, [8, 4]), buffer = bufferWith(driver, Float32Array.from(points.flatMap(place)));
    render(driver, pass([color(view)], { width: 8, height: 4, buffers: [buffer] }), C.SET_RENDER_PIPELINE, pipeline(driver, { ...POSITION, primitive: { topology } }),
      C.SET_VERTEX_BUFFER, 0, buffer, 0, buffer.size, C.DRAW, points.length, 1, 0, 0);
    return picture(await pixels(driver, texture), 8);
  };
  assert.deepEqual(await draw('point-list', [0, 0], [3, 1], [7, 3], [5, 2]), ['#.......', '...#....', '.....#..', '.......#']);
  // Whether the last pixel of a line is drawn depends on the GPU, so the lines end outside the target.
  assert.deepEqual(await draw('line-list', [2, 1], [9, 1], [4, 3], [9, 3]), ['........', '..######', '........', '....####']);
}

async function indirectBundlesAndQueries(driver) {
  const { texture, view } = target(driver), white = pipeline(driver), args = bufferOf(driver, [3, 1, 0, 0, 3, 1, 1, 0, 0]), indices = bufferWith(driver, Uint16Array.of(9, 0, 1, 2));
  const bundle = { commands: [C.SET_RENDER_PIPELINE, white, C.DRAW_INDIRECT, args, 0], bindGroups: [], buffers: [args], native: null };
  render(driver, pass([color(view)], { buffers: [args, indices] }), C.SET_SCISSOR_RECT, 0, 0, 2, 4, C.EXECUTE_BUNDLE, bundle, C.SET_SCISSOR_RECT, 3, 0, 1, 1,
    C.SET_RENDER_PIPELINE, white, C.SET_INDEX_BUFFER, indices, 'uint16', 0, 8, C.DRAW_INDEXED_INDIRECT, args, 16);
  assert.deepEqual(picture(await pixels(driver, texture), 4), ['##.#', '##..', '##..', '##..']);
  const set = driver.createQuerySet({ label: '', type: 'occlusion', count: 6 }), out = createBuffer(driver, 48, 0x20c);
  const query = (index, ...draws) => [C.BEGIN_OCCLUSION_QUERY, index, ...draws, C.END_OCCLUSION_QUERY];
  const queried = (occlusionQueries, ...commands) => render(driver, pass([color(view)], { occlusionQuerySet: set, occlusionQueries }), C.SET_RENDER_PIPELINE, white, ...commands);
  const results = async () => {
    submit(driver, C.RESOLVE_QUERY_SET, set, 0, 6, out, 0);
    return [...new BigUint64Array((await readBytes(driver, out, 48)).buffer)].map((value) => value !== 0n);
  };
  assert.deepEqual(await results(), [false, false, false, false, false, false]);
  queried([1, 3, 4], ...query(1, ...FULL_DRAW), ...query(3), ...query(4, ...FULL_DRAW, C.SET_SCISSOR_RECT, 0, 0, 0, 0, ...FULL_DRAW), C.SET_SCISSOR_RECT, 0, 0, 4, 4, ...FULL_DRAW);
  assert.deepEqual(await results(), [false, true, false, false, true, false]);
  // A later pass on the same set keeps results it does not name, and clears a query that draws nothing.
  queried([0, 4], ...query(0, ...FULL_DRAW), ...query(4));
  assert.deepEqual(await results(), [true, true, false, false, false, false]);
}

/** A strip of four vertices, numbered from 10, that covers the pixel its instance index names in a row of eight. */
const NUMBERED = Object.freeze({ primitive: { topology: 'triangle-strip' },
  vertex: `${FIRST}float4 main(uint v : SV_VertexID, uint i : SV_InstanceID) : SV_Position {
    uint corner = v + first_vertex - 10, pixel = i + first_instance;
    return float4(float(pixel + (corner & 1)) / 4 - 1, float((corner >> 1) * 2) - 1, 0, 1); }` });

async function firstVertexAndInstance(driver) {
  const { texture, view } = target(driver, [8, 1]), state = pipeline(driver, NUMBERED), indices = bufferWith(driver, Uint32Array.of(0, 1, 2, 3, 12, 13, 14, 15));
  const draw = async (...commands) => {
    render(driver, pass([color(view)], { width: 8, height: 1, buffers: [indices] }), C.SET_RENDER_PIPELINE, state, C.SET_INDEX_BUFFER, indices, 'uint32', 0, 32, ...commands);
    return picture(await pixels(driver, texture), 8)[0];
  };
  assert.equal(await draw(C.DRAW, 4, 2, 10, 3), '...##...');
  assert.equal(await draw(C.DRAW_INDEXED, 4, 1, 0, 10, 5, C.DRAW_INDEXED, 4, 1, 4, -2, 0), '#....#..');
}

async function immediates(driver) {
  const { texture, view } = target(driver, [4, 1]), M = 'cbuffer I : register(b3, space7) { float2 m; };\n';
  const state = pipeline(driver, { immediateSize: 8, primitive: { topology: 'triangle-strip' }, fragment: `${M}float4 main() : SV_Target0 { return float4(1, m.y, 0, 1); }`,
    vertex: `${M}float4 main(uint i : SV_VertexID) : SV_Position { return float4(((i & 1) ? 0.5 : 0) + m.x, (i & 2) ? 1 : -1, 0, 1); }` });
  const words = (...values) => new Uint32Array(Float32Array.from(values).buffer), draw = [C.DRAW, 4, 1, 0, 0];
  const bundle = { commands: [C.SET_RENDER_PIPELINE, state, C.SET_IMMEDIATES, 4, words(0.4), ...draw], bindGroups: [], buffers: [], native: null };
  render(driver, pass([color(view)], { width: 4, height: 1 }), C.SET_RENDER_PIPELINE, state, C.SET_IMMEDIATES, 0, words(-1, 0.2), ...draw,
    C.SET_IMMEDIATES, 0, words(0.5), ...draw, C.EXECUTE_BUNDLE, bundle);
  assert.deepEqual([...await pixels(driver, texture)], [255, 51, 0, 255, 0, 0, 0, 0, 255, 102, 0, 255, 255, 51, 0, 255]);
}

const EMPTY_SAMPLE_MASK = 1352; // a warning. WebGPU allows a mask of zero.
const RENDER_CASES = Object.freeze([
  ['vertex, instance and zero-stride buffers, index formats and restarts', vertexInputs],
  ['blending, blend constant and write masks', blending],
  ['depth and stencil tests, and a read-only attachment that the shader also reads', depthAndStencil],
  ['frag_depth is clamped to the depth range of the viewport', depthRange],
  ['multisampling: coverage, sample masks, resolve and discarded samples', multisampling, { allowed: [EMPTY_SAMPLE_MASK] }],
  ['slices of a 3D texture', volumeSlices],
  ['points and lines', pointsAndLines],
  ['indirect draws, bundles and occlusion queries', indirectBundlesAndQueries],
  ['first vertex and first instance', firstVertexAndInstance],
  ['immediates reach each stage, change between draws, and reset with a bundle', immediates],
]);

export { EMPTY_SAMPLE_MASK, FULL_DRAW, NUMBERED, RENDER_CASES };
