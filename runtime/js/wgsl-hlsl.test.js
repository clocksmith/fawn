// The HLSL details a D3D12 driver relies on: hidden constants, interstageMask, snorm10Mask and texture views.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WGSLError, createWGSLModule, generateHLSL } from './wgsl.js';

const hlslOf = (source, stage, options, features) => {
  const module = createWGSLModule(source, { features });
  assert.ok(module.valid, module.messages[0]?.message);
  return generateHLSL(module, { stage, entryPoint: 'main' }, options).hlsl;
};
const VERTEX = `
struct Out { @builtin(position) p: vec4f, @location(0) a: vec2f, @location(3) @interpolate(flat) b: u32, @location(1) c: f32 }
@vertex fn main(@location(2) v: vec3f) -> Out { return Out(vec4f(v, 1), v.xy, 7, v.z); }`;

test('the first vertex and instance come from hidden constants, only when a shader reads them', () => {
  const both = hlslOf(`@vertex fn main(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(v), f32(i), 0, 1); }`, 'vertex');
  assert.match(both, /cbuffer \w+ : register\(b1, space7\) \{ uint2 doe_first; \};/);
  assert.match(both, /doe_in\.vertex_index \+ doe_first\.x/);
  assert.match(both, /doe_in\.instance_index \+ doe_first\.y/);
  assert.doesNotMatch(hlslOf(VERTEX, 'vertex'), /space7/);
});

test('subgroup numbers come from the lowest invocation, with one input and one bit for each invocation', () => {
  const text = (size, inputs) => hlslOf(`enable subgroups; @group(0) @binding(0) var<storage, read_write> o: array<u32>;
    @compute @workgroup_size(${size}) fn main(${inputs}) { o[0] = n; }`, 'compute', undefined, ['subgroups']);
  const alone = text('8, 4, 2', '@builtin(subgroup_id) n: u32');
  assert.match(alone, /groupshared uint doe_subgroup_starts\[2\];/);
  assert.match(alone, /WaveActiveMin\(doe_index\)/);
  const indexed = text('33', '@builtin(num_subgroups) n: u32, @builtin(local_invocation_index) i: u32');
  assert.match(indexed, /groupshared uint doe_subgroup_starts\[2\];/);
  assert.match(indexed, /WaveActiveMin\(doe_in\.local_invocation_index\)/);
  for (const hlsl of [alone, indexed]) {
    assert.equal(hlsl.match(/SV_GroupIndex/g).length, 1);
    assert.doesNotMatch(hlsl, /InterlockedAdd/, 'the order of arrival changes from run to run');
  }
  assert.doesNotMatch(text('8', '@builtin(subgroup_size) n: u32'), /doe_subgroup_starts|SV_GroupIndex/);
});

test('subgroup numbers take one word when the bits for all invocations do not fit beside the shader\'s own workgroup memory', () => {
  const words = (size, count) => {
    const hlsl = hlslOf(`enable subgroups; requires subgroup_id; var<workgroup> scratch: array<u32, ${count}>;
      @group(0) @binding(0) var<storage, read_write> o: array<u32>;
      @compute @workgroup_size(${size}) fn main(@builtin(subgroup_id) n: u32) { scratch[n] = n; workgroupBarrier(); o[n] = scratch[n]; }`,
    'compute', undefined, ['subgroups']);
    return Number(/groupshared uint doe_subgroup_starts\[(\d+)\];/.exec(hlsl)[1]);
  };
  // 32768 bytes in all, and the shader's own variable counts in steps of 16.
  for (const [size, count, expected] of [[256, 8184, 8], [256, 8185, 1], [256, 8188, 1], [256, 8191, 1], [128, 8188, 4], [1024, 8160, 32], [1024, 8161, 1]])
    assert.equal(words(size, count), expected, `${size} invocations, ${count} words of its own`);
});

test('interstageMask leaves out the outputs that the fragment stage skips', () => {
  const all = hlslOf(VERTEX, 'vertex');
  for (const location of [0, 1, 3]) assert.match(all, new RegExp(`: TEXCOORD${location};`));
  const some = hlslOf(VERTEX, 'vertex', { interstageMask: 0b10 });
  const outputs = /struct DoeOutputs \{[^}]*\}/.exec(some)[0];
  assert.deepEqual(outputs.match(/SV_Position|TEXCOORD\d+/g), ['TEXCOORD1', 'SV_Position']);
  assert.doesNotMatch(some, /doe_out\.location_[03]/);
  assert.throws(() => hlslOf('@fragment fn main() {}', 'fragment', { interstageMask: 1 }), TypeError);
});

test('the position follows the locations in both stages, whatever the order in the shader', () => {
  const registers = (text, name) => new RegExp(`struct ${name} \\{[^}]*\\}`).exec(text)[0].match(/SV_\w+|TEXCOORD\d+/g);
  const fragment = hlslOf(`@fragment fn main(@builtin(front_facing) f: bool, @builtin(sample_index) s: u32, @location(1) c: f32,
    @builtin(position) p: vec4f, @location(0) a: vec2f) -> @location(0) vec4f { return p * c + f32(f) + f32(s) + a.x; }`, 'fragment');
  assert.deepEqual(registers(fragment, 'DoeInputs').slice(0, 3), ['TEXCOORD0', 'TEXCOORD1', 'SV_Position']);
  const clipped = hlslOf(`enable clip_distances;
    struct Out { @builtin(clip_distances) d: array<f32, 2>, @builtin(position) p: vec4f, @location(0) a: vec2f }
    @vertex fn main() -> Out { return Out(); }`, 'vertex', {}, ['clip-distances']);
  assert.deepEqual(registers(clipped, 'DoeOutputs').slice(0, 2), ['TEXCOORD0', 'SV_Position']);
});

test('snorm10Mask decodes an attribute from its bits', () => {
  const text = hlslOf(VERTEX, 'vertex', { snorm10Mask: 1 << 2 });
  assert.match(text, /uint4 location_2 : TEXCOORD2;/);
  assert.match(text, /float3\(doe_snorm10\(doe_in\.location_2\)\.xyz\)/);
  assert.match(hlslOf(VERTEX, 'vertex', { snorm10Mask: 1 }), /float3 location_2 : TEXCOORD2;/);
  assert.throws(() => hlslOf('@vertex fn main(@location(0) a: vec4u) -> @builtin(position) vec4f { return vec4f(a); }',
    'vertex', { snorm10Mask: 1 }), WGSLError);
});

test('workgroup counts and immediates use hidden constants', () => {
  const text = hlslOf(`requires immediate_address_space;
    var<immediate> scale: vec4f; @group(0) @binding(0) var<storage, read_write> o: vec4f;
    @compute @workgroup_size(1) fn main(@builtin(num_workgroups) n: vec3u) { o = scale * f32(n.x); }`, 'compute');
  assert.match(text, /register\(b0, space7\) \{ uint3 doe_num_workgroups; \};/);
  assert.match(text, /register\(b3, space7\) \{ uint4 \w+\[1\]; \};/);
  assert.match(text, /RWByteAddressBuffer \w+ : register\(u0, space0\);/);
});

test('2D and cube textures are arrays, whose first layer is read', () => {
  const text = hlslOf(`@group(2) @binding(1) var t: texture_2d<f32>; @group(2) @binding(2) var c: texture_cube<f32>;
    @group(2) @binding(3) var s: sampler; @group(2) @binding(4) var m: texture_multisampled_2d<f32>;
    @fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
      return textureSample(t, s, uv) + textureSample(c, s, vec3f(uv, 1)) + textureLoad(t, vec2u(1), 0) + textureLoad(m, vec2u(1), 0);
    }`, 'fragment');
  assert.match(text, /Texture2DArray<float4> \w+ : register\(t1, space2\);/);
  assert.match(text, /TextureCubeArray<float4> \w+ : register\(t2, space2\);/);
  assert.match(text, /Texture2DMS<float4> \w+ : register\(t4, space2\);/);
  assert.match(text, /\.Sample\(\w+, float3\(\w+, 0\)\)/);
  assert.match(text, /\.Load\(int4\(.*, 0, .*\)\)/);
});

test('private variables get their first value in the entry point', () => {
  const text = hlslOf(`struct S { a: vec3u, b: array<u32, 2> }
    var<private> zero: array<u32, 4>; var<private> one = 1u; var<private> whole = S(vec3u(2), array(3, 4));
    @group(0) @binding(0) var<storage, read_write> out: u32;
    @compute @workgroup_size(1) fn main() { out = zero[out] + one + whole.b[out]; }`, 'compute');
  assert.doesNotMatch(text, /^static (?!const).*=/m);
  const body = text.slice(text.indexOf('void doe_main'));
  for (const name of ['zero', 'one', 'whole']) assert.match(body, new RegExp(`^  ${name}_\\d+ = .*;$`, 'm'));
});

test('only a pointer parameter that is written is copied back', () => {
  const hlsl = hlslOf(`@group(0) @binding(0) var<storage, read_write> out: array<u32>;
    fn read(p: ptr<function, u32>) -> u32 { return *p; }
    fn write(p: ptr<function, u32>) { let q = p; *q = 42; }
    fn forward(p: ptr<function, u32>, unused: ptr<function, u32>) { write(p); }
    @compute @workgroup_size(1) fn main() { var x = out[0]; forward(&x, &x); out[0] = x + read(&x); }`, 'compute');
  assert.match(hlsl, /void write_\d+\(inout uint p_\d+\)/);
  assert.match(hlsl, /void forward_\d+\(inout uint p_\d+, uint unused_\d+\)/);
  assert.match(hlsl, /uint read_\d+\(uint p_\d+\)/);
});

test('a helper that returns early does not return the outputs of the entry point', () => {
  const text = hlslOf(`var<private> p: f32; fn f(x: f32) { if (x > 1) { return; } p = x; }
    @fragment fn main(@location(0) x: f32) -> @location(0) vec4f { f(x); return vec4f(p); }`, 'fragment');
  assert.equal(text.match(/return doe_out;/g).length, 1);
  assert.match(text, /\n +return;\n/);
});

test('workgroup dimensions stay in order and only array roots lose their wrappers', () => {
  const text = hlslOf(`
    struct Part { values: array<u32, 5> }
    var<workgroup> tiles: array<array<array<vec4f, 4>, 3>, 2>;
    var<workgroup> parts: array<Part, 6>;
    var<private> local: array<u32, 7>;
    @group(0) @binding(0) var<storage, read_write> out: u32;
    @compute @workgroup_size(1) fn main(@builtin(local_invocation_index) i: u32) {
      let row = tiles[i][i];
      tiles[1][0] = row;
      parts[i].values[i] = u32(row[i].x);
      local[i] = parts[i].values[i];
      out = local[i];
    }`, 'compute');
  assert.match(text, /groupshared float4 tiles_\d+\[2\]\[3\]\[4\];/);
  assert.match(text, /tiles_\d+\[\w+\]\[\w+\]\[\w+\] = \(\(float4\)0\);/);
  assert.doesNotMatch(text, /\(float4\[3\]\[4\]\)0/);
  assert.doesNotMatch(text, /tiles_\d+\.items/);
  assert.match(text, /groupshared Part_s\d+ parts_\d+\[6\];/);
  assert.match(text, /parts_\d+\[min\(\w+, 5u\)\]\.values_\d+\.items\[min\(\w+, 4u\)\]/);
  assert.match(text, /local_\d+\.items\[min\(\w+, 6u\)\]/);
});

test('workgroup arrays specialize dimensions before declaring and clearing rows', () => {
  const module = createWGSLModule(`
    override n: u32 = 2;
    var<workgroup> grid: array<array<u32, 3>, n>;
    @group(0) @binding(0) var<storage, read_write> out: u32;
    @compute @workgroup_size(1) fn main() { out = grid[n - 1u][1]; }`);
  assert.ok(module.valid, module.messages[0]?.message);
  for (const n of [5, 9]) {
    const { hlsl } = generateHLSL(module, { stage: 'compute', entryPoint: 'main', constants: { n } });
    assert.equal(/groupshared uint grid_\d+(.*);/.exec(hlsl)?.[1], `[${n}][3]`);
    assert.match(hlsl, /grid_\d+\[\w+\]\[\w+\] = 0u;/);
    assert.doesNotMatch(hlsl, /\(uint\[3\]\)0/);
  }
});
