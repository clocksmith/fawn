// The module, reflection and generator interface used by the WebGPU frontend and the drivers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { denseSlots } from './wgsl-msl.js';
import {
  HLSL_TARGET, MSL_TARGET, SPIRV_ROBUST_TARGET, SPIRV_TARGET,
  createWGSLModule, generateHLSL, generateMSL, generateSPIRV, reflectWGSL,
} from './wgsl.js';

const source = `
@id(7) override count: u32;
override scale = 2.0;
@group(1) @binding(3) var<storage, read_write> data: array<f32>;
@group(0) @binding(2) var<uniform> offsets: array<vec4f, 2>;
var<workgroup> shared_sum: array<u32, 4>;
@compute @workgroup_size(count, 2) fn main(@builtin(local_invocation_index) i: u32) {
  shared_sum[i % 4u] = i;
  data[i] = offsets[i % 2u].x * scale;
}`;

test('one module lists messages, entry points and overrides without throwing', () => {
  const module = createWGSLModule(source, { features: new Set(['shader-f16']) });
  assert.equal(module.code, source);
  assert.equal(module.valid, true);
  assert.deepEqual(module.messages, []);
  assert.deepEqual(module.entryPoints, [{ name: 'main', stage: 'compute' }]);
  assert.deepEqual(module.overrides, [
    { name: 'count', id: 7, type: 'u32', hasDefault: false },
    { name: 'scale', id: null, type: 'f32', hasDefault: true },
  ]);
  const broken = createWGSLModule('const a = 1;\nconst b = c;');
  assert.equal(broken.valid, false);
  assert.deepEqual(broken.entryPoints, []);
  const [message] = broken.messages;
  assert.deepEqual(
    [message.type, message.line, message.column, message.offset, message.length],
    ['error', 2, 11, 23, 1]
  );
  assert.throws(() => reflectWGSL(broken, { stage: 'compute', entryPoint: 'main' }), { name: 'WGSLError' });
});

test('reflection evaluates overrides and lists every used binding', () => {
  const module = createWGSLModule(source);
  const stage = { stage: 'compute', entryPoint: 'main', constants: { 7: 4 } };
  assert.deepEqual(reflectWGSL(module, stage), {
    name: 'main', stage: 'compute', workgroupSize: [4, 2, 1], workgroupMemorySize: 16,
    bindings: [
      { group: 0, binding: 2, name: 'offsets', kind: 'buffer', type: 'uniform', minBindingSize: 32 },
      { group: 1, binding: 3, name: 'data', kind: 'buffer', type: 'storage', minBindingSize: 4 },
    ],
    samplingPairs: [],
    inputs: [{ builtin: 'local_invocation_index', type: 'u32' }],
    outputs: [],
    immediateSize: 0,
    immediateMask: 0,
  });
  assert.throws(() => reflectWGSL(module, { ...stage, constants: undefined }), /missing pipeline constant/);
  assert.throws(() => reflectWGSL(module, { ...stage, constants: { count: 4 } }), /unknown pipeline constant/);
});

test('generators share the module and honour driver slots', () => {
  const module = createWGSLModule(source);
  const stage = { stage: 'compute', entryPoint: 'main', constants: { 7: 4 } };
  const { spirv, entryPoint } = generateSPIRV(module, stage);
  assert.equal(spirv[0], 0x07230203);
  assert.equal(entryPoint, 'doe_main');
  assert.deepEqual(generateMSL(module, stage).bindings.map(item => item.slot), [0, 1]);
  const metal = generateMSL(module, stage, { slot: (group, binding) => group * 8 + binding });
  assert.deepEqual(metal.bindings, [
    { group: 0, binding: 2, table: 'buffer', slot: 2 }, { group: 1, binding: 3, table: 'buffer', slot: 11 },
  ]);
  assert.match(metal.msl, /\[\[buffer\(2\)\]\]/);
  assert.match(metal.msl, /\[\[buffer\(11\)\]\]/);
  assert.match(metal.msl, /sizes\[11\]/);
  assert.equal(metal.usesBufferSizes, true);
  const { hlsl, targetProfile } = generateHLSL(module, stage);
  assert.match(hlsl, /register\(b2, space0\)/);
  assert.match(hlsl, /register\(u3, space1\)/);
  assert.equal(targetProfile, 'cs_6_0');
});

test('default Metal slots count each kind from zero in every entry point', () => {
  const kinds = ['array', 'texture', 'sampler', 'texture', 'struct', 'texture', 'sampler'];
  assert.deepEqual([...denseSlots(kinds.map(kind => ({ type: { kind } }))).values()], [0, 0, 0, 1, 1, 2, 1]);
  const module = createWGSLModule(`
    @group(0) @binding(0) var<storage, read_write> a: array<u32>;
    @group(0) @binding(1) var<storage, read_write> b: array<u32>;
    @compute @workgroup_size(1) fn first() { a[0] = 1u; }
    @compute @workgroup_size(1) fn second() { b[0] = 1u; }`);
  for (const [entryPoint, binding] of [['first', 0], ['second', 1]]) {
    assert.deepEqual(generateMSL(module, { stage: 'compute', entryPoint }).bindings,
      [{ group: 0, binding, table: 'buffer', slot: 0 }]);
  }
});

test('generator options are checked and never ignored', () => {
  const module = createWGSLModule(`
    struct Out { @builtin(position) position: vec4f, @location(0) color: vec4f }
    @vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
      var out: Out;
      out.position = vec4f(f32(i), 0.0, 0.0, 1.0);
      out.color = vec4f(1.0, 0.0, 0.0, 1.0);
      return out;
    }
    @fragment fn fs(@location(0) color: vec4f) -> @location(0) vec4f { return color; }`);
  assert.deepEqual(module.messages, []);
  const vertex = { stage: 'vertex', entryPoint: 'vs' }, fragment = { stage: 'fragment', entryPoint: 'fs' };
  assert.equal(generateMSL(module, fragment, { sampleMask: 0xffffffff }).msl, generateMSL(module, fragment).msl);
  assert.match(generateMSL(module, fragment, { sampleMask: 5 }).msl, /sample_mask = 5u/);
  assert.match(generateMSL(module, fragment, { sampleMask: 0 }).msl, /sample_mask = 0u/);
  const masked = createWGSLModule('@fragment fn fs() -> @builtin(sample_mask) u32 { return 3u; }');
  assert.match(generateMSL(masked, fragment, { sampleMask: 6 }).msl, /sample_mask = 3u & 6u/);
  const deep = createWGSLModule('@fragment fn fs(@location(0) d: f32) -> @builtin(frag_depth) f32 { return d; }');
  const clamped = generateMSL(deep, fragment, { depthRangeSlot: 28 });
  assert.equal(clamped.usesDepthRange, true);
  assert.match(clamped.msl, /constant float2& doe_depth_range \[\[buffer\(28\)\]\]/);
  assert.match(clamped.msl, /frag_depth = clamp\([^,]+, doe_depth_range\.x, doe_depth_range\.y\);/);
  assert.equal(generateMSL(deep, fragment).usesDepthRange, false);
  assert.equal(generateMSL(module, fragment, { depthRangeSlot: 28 }).msl, generateMSL(module, fragment).msl);
  assert.match(generateHLSL(module, vertex, { interstageMask: 1 }).hlsl, /TEXCOORD0/);
  assert.doesNotMatch(generateHLSL(module, vertex, { interstageMask: 0 }).hlsl, /TEXCOORD0/);
  assert.throws(() => generateMSL(module, vertex, { sampleMask: 5 }), TypeError);
  assert.throws(() => generateHLSL(module, fragment, { interstageMask: 1 }), TypeError);
  for (const value of [-1, 0.5, 2 ** 32, '1']) {
    assert.throws(() => generateMSL(module, fragment, { sampleMask: value }), TypeError);
    assert.throws(() => generateMSL(module, fragment, { depthRangeSlot: value }), TypeError);
    assert.throws(() => generateHLSL(module, vertex, { interstageMask: value }), TypeError);
  }
});

test('the target of a module changes no result except the bounds of buffers on robust devices', () => {
  const stage = { stage: 'compute', entryPoint: 'main', constants: { 7: 4 } };
  const plain = createWGSLModule(source);
  const spirv = [...generateSPIRV(plain, stage).spirv];
  const { msl } = generateMSL(plain, stage), { hlsl } = generateHLSL(plain, stage);
  for (const target of [SPIRV_TARGET, SPIRV_ROBUST_TARGET, MSL_TARGET, HLSL_TARGET]) {
    const module = createWGSLModule(source, { target });
    assert.deepEqual(reflectWGSL(module, stage), reflectWGSL(plain, stage));
    // The order of the calls must not matter, or a module could lose its checks without asking for that.
    assert.equal(generateMSL(module, stage).msl, msl);
    assert.equal(generateHLSL(module, stage).hlsl, hlsl);
    const words = [...generateSPIRV(module, stage).spirv];
    if (target === SPIRV_ROBUST_TARGET) assert.ok(words.length < spirv.length);
    else assert.deepEqual(words, spirv);
  }
  for (const target of [null, 'spirv', {}]) assert.throws(() => createWGSLModule(source, { target }), TypeError);
});

test('robust devices keep every check that does not depend on the size of a binding', () => {
  const minimum = 38; // GLSL.std.450 UMin
  const checks = (body, target) => {
    const module = createWGSLModule(`struct Item { list: array<u32, 4>, lanes: vec4u }
      @group(0) @binding(0) var<storage, read_write> items: array<Item>;
      var<workgroup> shared_list: array<u32, 4>; var<private> own: array<u32, 4>;
      @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) { let i = id.x; ${body} }`, { target });
    const { spirv } = generateSPIRV(module, { stage: 'compute', entryPoint: 'main' });
    let count = 0;
    for (let at = 5; at < spirv.length; at += spirv[at] >>> 16) {
      if ((spirv[at] & 0xffff) === 12 && spirv[at + 4] === minimum) count++;
    }
    return count;
  };
  for (const [body, usual, robust] of [
    ['items[i].list[0] = 1u;', 1, 0],
    ['items[i].list[i] = 1u;', 2, 1],
    ['items[i].lanes[i] = 1u;', 2, 1],
    ['shared_list[i] = 1u; own[i] = 1u; items[0].list[0] = shared_list[0] + own[0];', 2, 2],
  ]) {
    assert.equal(checks(body, SPIRV_TARGET), usual, body);
    assert.equal(checks(body, SPIRV_ROBUST_TARGET), robust, body);
  }
});
