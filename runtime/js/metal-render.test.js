// Exact pixels of render pipelines and passes, worked out from the WebGPU spec. Run it as metal-driver.test.js says.
// Most shaders are hand-written Metal, because the WGSL compiler has no textures and few stage inputs yet.
import assert from 'node:assert/strict';
import { C, COMPUTE_PASS, createBuffer, createTexture, createView, readBytes, run, runMetal, submit, wgslStage, withDriver } from './tests/metal-fixture.js';
import { FULL, HEADER, KEEP, NO_BLEND, PRIMITIVE, color, depth, depthState, floatBuffer, pass, picture, pipeline, pixels, render, target } from './tests/metal-render-fixture.js';
import { createWGSLModule } from './wgsl.js';

run('a WGSL triangle, viewport, scissor, and exact clears', async () => {
  await withDriver(async (driver) => {
    const module = createWGSLModule(`@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
      if (i == 0u) { return vec4f(-1.0, -1.0, 0.0, 1.0); } if (i == 1u) { return vec4f(3.0, -1.0, 0.0, 1.0); } return vec4f(-1.0, 3.0, 0.0, 1.0); }
      @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0, 0.0, 0.2, 1.0); }`);
    const triangle = driver.createRenderPipeline({ label: '', layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: [], immediateSize: 0 }),
      vertex: { stage: wgslStage(module, 'vertex', 'vs'), buffers: [] }, primitive: PRIMITIVE, depthStencil: null,
      multisample: { count: 1, mask: 0xffffffff, alphaToCoverageEnabled: false }, fragment: { stage: wgslStage(module, 'fragment', 'fs'), targets: [NO_BLEND] } });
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

run('frag_depth is clamped to the depth range of the viewport, whatever clips the depth', async () => {
  const VALUES = [-1, 0, 0.1, 0.9, 2];
  const module = createWGSLModule(`@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
      return vec4f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1, 0.5, 1); }
    @fragment fn fs(@builtin(position) at: vec4f) -> @builtin(frag_depth) f32 {
      let values = array(${VALUES.map((value) => value.toFixed(1)).join()}); return values[u32(at.x)]; }`);
  await withDriver(async (driver) => {
    const writer = (unclippedDepth) => driver.createRenderPipeline({ label: '',
      layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: [], immediateSize: 0 }),
      vertex: { stage: wgslStage(module, 'vertex', 'vs'), buffers: [] }, primitive: { ...PRIMITIVE, unclippedDepth },
      depthStencil: depthState({ depthWriteEnabled: true }), multisample: { count: 1, mask: 0xffffffff, alphaToCoverageEnabled: false },
      fragment: { stage: wgslStage(module, 'fragment', 'fs'), targets: [] } });
    for (const unclippedDepth of [false, true]) {
      const stored = createTexture(driver, 'depth32float', [VALUES.length, 3], { usage: 0x17 });
      const row = (y) => [C.SET_SCISSOR_RECT, 0, y, VALUES.length, 1, C.DRAW, 3, 1, 0, 0];
      const viewport = (near, far) => [C.SET_VIEWPORT, 0, 0, VALUES.length, 3, near, far];
      // The first row has the range every pass starts with. The others change it between draws of one pipeline.
      render(driver, pass([], { width: VALUES.length, height: 3, depthStencilAttachment: depth(createView(driver, stored)) }),
        C.SET_RENDER_PIPELINE, writer(unclippedDepth), ...row(0), ...viewport(0.25, 0.75), ...row(1), ...viewport(0.5, 0.5), ...row(2));
      const depths = new Float32Array((await pixels(driver, stored)).buffer), rowOf = (y) => [...depths.subarray(y * VALUES.length, (y + 1) * VALUES.length)];
      assert.deepEqual(rowOf(0), [0, 0, Math.fround(0.1), Math.fround(0.9), 1]);
      assert.deepEqual(rowOf(1), [0.25, 0.25, 0.25, 0.75, 0.75]);
      assert.deepEqual(rowOf(2), Array(VALUES.length).fill(0.5));
    }
  });
});

run('multisampling: shader coverage, resolve and discarded samples', async () => {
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
  });
});

// The final coverage of a fragment is its rasterized samples AND the pipeline mask AND the shader's own mask.
run('a partial sample mask, with and without a fragment stage', async () => {
  await withDriver(async (driver) => {
    const module = createWGSLModule(`
      @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
        return vec4f(select(-1.0, 3.0, i == 1u), select(-1.0, 3.0, i == 2u), 0.5, 1.0); }
      @fragment fn plain() -> @location(0) vec4f { return vec4f(1.0); }
      @fragment fn clear_alpha() -> @location(0) vec4f { return vec4f(1.0, 1.0, 1.0, 0.0); }
      struct Out { @location(0) color: vec4f, @builtin(sample_mask) mask: u32 }
      @fragment fn own_mask() -> Out { return Out(vec4f(1.0), 0x3u); }
      @group(0) @binding(0) var color: texture_multisampled_2d<f32>;
      @group(0) @binding(0) var deep: texture_depth_multisampled_2d;
      @group(0) @binding(1) var<storage, read_write> out: array<f32, 4>;
      @compute @workgroup_size(1) fn read_color() { for (var i = 0; i < 4; i++) { out[i] = textureLoad(color, vec2i(1, 0), i).r; } }
      @compute @workgroup_size(1) fn read_depth() { for (var i = 0; i < 4; i++) { out[i] = textureLoad(deep, vec2i(1, 0), i); } }`);
    const layoutOf = (entries) => {
      const group = driver.createBindGroupLayout({ label: '', entries });
      return { group, pipeline: driver.createPipelineLayout({ label: '', bindGroupLayouts: entries.length ? [group] : [], immediateSize: 0 }) };
    };
    const out = createBuffer(driver, 16), empty = layoutOf([]).pipeline, size = [2, 1];
    const samples = async (view, entryPoint) => {
      const layout = layoutOf([{ binding: 0, visibility: 4, kind: 'texture', sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: true },
        { binding: 1, visibility: 4, kind: 'buffer', type: 'storage', hasDynamicOffset: false, minBindingSize: 16 }]);
      const none = { buffer: null, offset: 0, size: 0, sampler: null, view: null };
      const group = driver.createBindGroup({ label: '', layout: layout.group, entries: [{ ...none, binding: 0, view }, { ...none, binding: 1, buffer: out, size: 16 }] });
      const reader = driver.createComputePipeline({ label: '', layout: layout.pipeline, compute: wgslStage(module, 'compute', entryPoint) });
      submit(driver, C.BEGIN_COMPUTE_PASS, COMPUTE_PASS, C.SET_COMPUTE_PIPELINE, reader, C.SET_BIND_GROUP, 0, group, 0, C.DISPATCH, 1, 1, 1, C.END_COMPUTE_PASS);
      return [...new Float32Array((await readBytes(driver, out, 16)).buffer)];
    };
    const drawWith = (mask, { fragment = null, count = 4, alphaToCoverageEnabled = false, depthStencil = null }) => [C.SET_RENDER_PIPELINE, driver.createRenderPipeline({
      label: '', layout: empty, vertex: { stage: wgslStage(module, 'vertex', 'vs'), buffers: [] }, primitive: PRIMITIVE, depthStencil,
      multisample: { count, mask, alphaToCoverageEnabled }, fragment: fragment && { stage: wgslStage(module, 'fragment', fragment), targets: [NO_BLEND] } }), C.DRAW, 3, 1, 0, 0];

    const many = createTexture(driver, 'rgba8unorm', size, { sampleCount: 4, usage: 0x14 }), manyView = createView(driver, many), one = target(driver, size);
    // The clear value is 51, so two drawn samples of four resolve to (2 * 255 + 2 * 51) / 4 = 153.
    for (const [mask, options, covered, resolved] of [
      [0b0101, { fragment: 'plain' }, [1, 0, 1, 0], 153], [0b1000, { fragment: 'plain' }, [0, 0, 0, 1], 102],
      [0b0110, { fragment: 'own_mask' }, [0, 1, 0, 0], 102], [0xffffffff, { fragment: 'own_mask' }, [1, 1, 0, 0], 153],
      [0, { fragment: 'plain' }, [0, 0, 0, 0], 51], [0xfffffff0, { fragment: 'plain' }, [0, 0, 0, 0], 51], [0xffffffff, { fragment: 'plain' }, [1, 1, 1, 1], 255],
      [0b0101, { fragment: 'plain', alphaToCoverageEnabled: true }, [1, 0, 1, 0], 153],
      [0b0101, { fragment: 'clear_alpha', alphaToCoverageEnabled: true }, [0, 0, 0, 0], 51],
    ]) {
      const attachment = color(manyView, { resolveTarget: one.view, clearValue: [0.2, 0.2, 0.2, 0.2] });
      render(driver, pass([attachment], { width: 2, height: 1, sampleCount: 4 }), ...drawWith(mask, options));
      const what = `mask ${mask.toString(2)} with ${JSON.stringify(options)}`;
      assert.deepEqual(await samples(manyView, 'read_color'), covered.map((isDrawn) => (isDrawn ? 1 : Math.fround(0.2))), what);
      assert.deepEqual([(await pixels(driver, one.texture))[0], (await pixels(driver, one.texture))[4]], [resolved, resolved], what);
    }

    const deep = createTexture(driver, 'depth32float', size, { sampleCount: 4, usage: 0x14 }), deepView = createView(driver, deep);
    for (const [mask, expected] of [[0b0101, [0.5, 1, 0.5, 1]], [0b1000, [1, 1, 1, 0.5]], [0xffffffff, [0.5, 0.5, 0.5, 0.5]], [0, [1, 1, 1, 1]]]) {
      render(driver, pass([], { width: 2, height: 1, sampleCount: 4, depthStencilAttachment: depth(deepView) }),
        ...drawWith(mask, { depthStencil: depthState({ depthWriteEnabled: true }) }));
      assert.deepEqual(await samples(deepView, 'read_depth'), expected, `mask ${mask.toString(2)} without a fragment stage`);
    }

    // With one sample the mask has one bit.
    for (const [mask, expected] of [[0xfffffffe, 0], [1, 255]]) {
      render(driver, pass([color(one.view)], { width: 2, height: 1 }), ...drawWith(mask, { fragment: 'plain', count: 1 }));
      assert.equal((await pixels(driver, one.texture))[0], expected, `mask ${mask} with one sample`);
    }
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

// Each quad covers one pixel of an 8-pixel row. Its instance attribute names the pixel.
const QUAD_ROW = Object.freeze({ vertex: `struct In { float2 corner [[attribute(0)]]; float pixel [[attribute(1)]]; };
  vertex float4 doe_v(In in [[stage_in]]) { return float4((in.pixel + in.corner.x) / 4 - 1, in.corner.y * 2 - 1, 0, 1); }`,
buffers: [{ arrayStride: 8, stepMode: 'vertex', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] },
  { arrayStride: 4, stepMode: 'instance', attributes: [{ format: 'float32', offset: 0, shaderLocation: 1 }] }] });
const words = (driver, Type, ...values) => {
  const buffer = createBuffer(driver, Math.ceil(values.length * Type.BYTES_PER_ELEMENT / 4) * 4);
  driver.writeBuffer(buffer, 0, new Uint8Array(Type.from(values).buffer));
  return buffer;
};

run('indirect draws that leave a buffer draw nothing', async () => {
  for (const features of [[], ['indirect-first-instance']]) await withDriver(async (driver) => {
    const { texture, view } = target(driver, [8, 1]), row = pipeline(driver, QUAD_ROW), strip = pipeline(driver, { ...QUAD_ROW, primitive: { topology: 'triangle-strip' } });
    const corners = floatBuffer(driver, 0, 0, 1, 0, 0, 1, 1, 1, 9, 9), at = floatBuffer(driver, 0, 1, 2, 3, 4, 5, 6, 7);
    const short = words(driver, Uint16Array, 0, 1, 2, 2, 1, 3, 5, 4, 0xffff, 0), long = words(driver, Uint32Array, 0, 1, 2, 0xffffffff, 2, 1, 3, 4);
    const draw = async (format, args, { state = row, offset = 4 } = {}) => {
      const indirect = words(driver, Uint32Array, ...Array(offset / 4).fill(77), ...args), indices = format === 'uint16' ? short : long;
      render(driver, pass([color(view)], { width: 8, height: 1, buffers: [corners, at, indirect, indices] }), C.SET_RENDER_PIPELINE, state,
        C.SET_VERTEX_BUFFER, 0, corners, 0, 40, C.SET_VERTEX_BUFFER, 1, at, 4, 16, ...(format ? [C.SET_INDEX_BUFFER, indices, format, 0, indices.size] : []),
        format ? C.DRAW_INDEXED_INDIRECT : C.DRAW_INDIRECT, indirect, offset);
      return picture(await pixels(driver, texture), 8)[0];
    };
    const NOTHING = '........', first = features.length ? '...##...' : NOTHING;
    assert.equal(await draw(null, [4, 4, 0, 0], { state: strip }), '.####...'); // instances 0 to 3 are at pixels 1 to 4
    assert.equal(await draw(null, [4, 2, 0, 2], { state: strip }), first, 'first instance');
    assert.equal(await draw(null, [4, 5, 0, 0], { state: strip }), NOTHING, 'too many instances');
    assert.equal(await draw(null, [4, 1, 2, 0], { state: strip }), NOTHING, 'too many vertices');
    assert.equal(await draw(null, [4, 1, 0xffffffff, 0], { state: strip }), NOTHING, 'a sum above 32 bits');
    assert.equal(await draw('uint16', [6, 2, 0, 0, 0]), '.##.....');
    assert.equal(await draw('uint16', [6, 2, 0, 0, 2]), first, 'first instance');
    assert.equal(await draw('uint16', [6, 1, 0, 2, 0]), NOTHING, 'base vertex too high');
    assert.equal(await draw('uint16', [6, 1, 0, 0xffffffff, 0]), NOTHING, 'negative vertex');
    assert.equal(await draw('uint16', [3, 1, 5, 0, 0]), NOTHING, 'index 5 of five vertices');
    assert.equal(await draw('uint16', [6, 1, 5, 0, 0]), NOTHING, 'more indices than the buffer has');
    assert.equal(await draw('uint32', [7, 1, 0, 0, 0], { state: strip }), '.#......', 'a restart is not an index');
    assert.equal(await draw('uint32', [3, 1, 3, 0, 0]), NOTHING, 'in a list it is one');
  }, features);
});

run('indexed draws right after a copy wrote the indices, on the GPU or on the processor', async () => {
  await withDriver(async (driver) => {
    const { texture, view } = target(driver, [8, 1]), row = pipeline(driver, QUAD_ROW), COUNT = 6 * 3000; // several scan workgroups
    const corners = floatBuffer(driver, 9, 9, 0, 0, 1, 0, 0, 1, 1, 1), at = floatBuffer(driver, 6, 2), indices = createBuffer(driver, COUNT * 2);
    const setup = [C.SET_RENDER_PIPELINE, row, C.SET_VERTEX_BUFFER, 0, corners, 0, 40, C.SET_VERTEX_BUFFER, 1, at, 0, 8, C.SET_INDEX_BUFFER, indices, 'uint16', 0, COUNT * 2];
    const onGPU = [C.CLEAR_BUFFER, indices, 0, 4]; // the copy after it goes to the GPU too
    // Base vertex 1 makes 3 the last good index.
    for (const [last, expected, before] of [[3, '..#.....', onGPU], [4, '........', onGPU], [3, '..#.....', []], [4, '........', []]]) {
      const values = Array.from({ length: COUNT }, (_, i) => (i === COUNT - 1 ? last : [0, 1, 2, 2, 1, 3][i % 6]));
      const source = words(driver, Uint16Array, ...values);
      submit(driver, ...before, C.COPY_BUFFER_TO_BUFFER, source, 0, indices, 0, COUNT * 2, C.BEGIN_RENDER_PASS, pass([color(view)], { width: 8, height: 1, buffers: [corners, at, indices] }),
        ...setup, C.DRAW_INDEXED, COUNT, 1, 0, 1, 1, C.END_RENDER_PASS);
      assert.equal(picture(await pixels(driver, texture), 8)[0], expected);
    }
    await driver.onSubmittedWorkDone();
    render(driver, pass([color(view)], { width: 8, height: 1, buffers: [corners, at, indices] }), ...setup, C.DRAW_INDEXED, 6, 1, 0, 1, 1);
    assert.equal(picture(await pixels(driver, texture), 8)[0], '..#.....', 'the processor scans once the GPU is done');
  });
});

run('0xffff is an ordinary index in a list', async () => {
  await withDriver(async (driver) => {
    const corners = new Float32Array(2 * 65536);
    corners.set([-1, 3, -1, -1, 3, -1], 2 * 65533);
    const vertices = createBuffer(driver, corners.byteLength), indices = words(driver, Uint16Array, 65533, 65534, 65535, 0), { texture, view } = target(driver);
    driver.writeBuffer(vertices, 0, new Uint8Array(corners.buffer));
    const list = pipeline(driver, { vertex: 'struct In { float2 p [[attribute(0)]]; }; vertex float4 doe_v(In in [[stage_in]]) { return float4(in.p, 0, 1); }',
      buffers: [{ arrayStride: 8, stepMode: 'vertex', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }] });
    render(driver, pass([color(view)]), C.SET_RENDER_PIPELINE, list, C.SET_VERTEX_BUFFER, 0, vertices, 0, corners.byteLength, C.SET_INDEX_BUFFER, indices, 'uint16', 0, 8, C.DRAW_INDEXED, 3, 1, 0, 0, 0);
    assert.deepEqual(picture(await pixels(driver, texture), 4), ['####', '####', '####', '####']);
  });
});
