// What each optional feature that changes shaders or texture formats adds, checked with exact values through WebGPU.
// Each case gets a device that has its feature. optional-features.test.js runs them on this machine's adapter.
import assert from 'node:assert/strict';
import { GPUBufferUsage as B, GPUTextureUsage as T } from '../gpu-constants.js';
import { TEXTURE_FORMATS } from '../texture-formats.js';
import { readWords, submit } from './frontend-fixture.js';

const ROW_BYTES = 256;
const CORNER = `
fn corner(i: u32) -> vec4f { return vec4f(select(-1.0, 3.0, i == 1u), select(-1.0, 3.0, i == 2u), 0.5, 1.0); }`;
const FULL_TRIANGLE = `${CORNER}
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return corner(i); }`;

const group = (device, pipeline, resources) => device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0), entries: resources.map((resource, binding) => ({ binding, resource })),
});

/** Run `code` once with `resources` at bindings 0, 1, … of group 0. */
function compute(device, code, resources, workgroups = 1) {
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }) } });
  submit(device, encoder => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group(device, pipeline, resources));
    pass.dispatchWorkgroups(workgroups);
    pass.end();
  });
}

function storage(device, data) {
  const buffer = device.createBuffer({ size: data.byteLength, usage: B.STORAGE | B.UNIFORM | B.COPY_SRC | B.COPY_DST });
  device.queue.writeBuffer(buffer, 0, data);
  return { buffer };
}

/** Draw with entry points `vertex` and `fragment` of `code`, and return the tight bytes of the first color target. */
async function draw(device, code, { size = [4, 4], format = 'rgba8unorm', blend, count = 3, instances = 1, clearValue, sampleCount = 1, isResolved = false } = {}) {
  const module = device.createShaderModule({ code });
  const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, multisample: { count: sampleCount },
    fragment: { module, targets: [{ format, blend }] } });
  const create = samples => device.createTexture({ size, format, sampleCount: samples, usage: T.RENDER_ATTACHMENT | (samples === 1 ? T.COPY_SRC : 0) });
  const texture = create(1), drawn = sampleCount === 1 ? texture : create(sampleCount);
  submit(device, encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: drawn.createView(), resolveTarget: isResolved ? texture.createView() : undefined,
      loadOp: 'clear', storeOp: 'store', clearValue }] });
    pass.setPipeline(pipeline);
    pass.draw(count, instances);
    pass.end();
  });
  return texels(device, texture);
}

async function texels(device, texture) {
  const { width, height } = texture, { bytes: texelBytes } = TEXTURE_FORMATS[texture.format];
  const buffer = device.createBuffer({ size: ROW_BYTES * height, usage: B.COPY_SRC | B.COPY_DST });
  submit(device, encoder => encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: ROW_BYTES }, [width, height]));
  const bytes = new Uint8Array(Uint32Array.from(await readWords(device, buffer)).buffer);
  return Array.from({ length: height }, (_, y) => [...bytes.subarray(y * ROW_BYTES, y * ROW_BYTES + width * texelBytes)]).flat();
}

/** One character per pixel of four bytes: # where red is not zero. */
const picture = (bytes, width) => Array.from({ length: bytes.length / 4 / width }, (_, y) =>
  Array.from({ length: width }, (_, x) => (bytes[(y * width + x) * 4] ? '#' : '.')).join(''));

// === Texel values that every format of a kind stores exactly ===

const VALUES = Object.freeze({
  unorm: [1, 1 / 3, 0, 2 / 3], snorm: [1, -1, 0, -1], uint: [1, 2, 3, 1], sint: [-1, 2, -3, 4], float: [1, -2, 0.5, 4], ufloat: [1, 0.5, 2, 1],
});
const HALVES = new Map([[1, 0x3c00], [-2, 0xc000], [0.5, 0x3800], [4, 0x4400]]);
const TYPES = Object.freeze({ uint: 'vec4u', sint: 'vec4i' });
const PACKED = Object.freeze({
  rgb10a2unorm: [1023, 341, 0, 2], rgb10a2uint: VALUES.uint,
  rg11b10ufloat: [15 << 6, 14 << 6, 16 << 5], // exponents of 1, 0.5 and 2 above empty mantissas
});
const PACKED_SHIFTS = Object.freeze({ rgb10a2unorm: [0, 10, 20, 30], rgb10a2uint: [0, 10, 20, 30], rg11b10ufloat: [0, 11, 22] });

const kindOf = format => format.match(/ufloat|unorm|snorm|uint|sint|float/)[0];
const channelsOf = format => (format.startsWith('rg11') ? 3 : format.startsWith('rgb10') ? 4 : format.match(/^[rgba]+/)[0].length);
const wgslValue = kind => `${TYPES[kind] ?? 'vec4f'}(${VALUES[kind].join(', ')})`;

/** The bytes of one texel that holds the values of its kind. */
function encode(format) {
  if (PACKED[format]) {
    const word = PACKED[format].reduce((bits, value, i) => bits | value << PACKED_SHIFTS[format][i], 0);
    return [...new Uint8Array(Uint32Array.of(word).buffer)];
  }
  const kind = kindOf(format), bits = Number(format.match(/\d+/)[0]), values = VALUES[kind].slice(0, channelsOf(format));
  if (kind === 'float' && bits === 32) return [...new Uint8Array(Float32Array.from(values).buffer)];
  const scale = { unorm: 2 ** bits - 1, snorm: 2 ** (bits - 1) - 1 }[kind] ?? 1;
  const words = values.map(value => (kind === 'float' ? HALVES.get(value) : Math.round(value * scale)));
  const Words = { 8: Uint8Array, 16: Uint16Array, 32: Uint32Array }[bits];
  return [...new Uint8Array(Words.from(words).buffer)];
}

/** Store the values in one texel of each format, check its bytes, load it in a shader, and check the values. */
async function storesAndLoads(device, formats, { access }) {
  for (const format of formats) {
    const kind = kindOf(format), type = TYPES[kind] ?? 'vec4f', channels = channelsOf(format);
    const texture = device.createTexture({ size: [2, 1], format, usage: T.STORAGE_BINDING | T.COPY_SRC | T.COPY_DST });
    const view = texture.createView(), loaded = storage(device, new Uint32Array(4));
    const store = `@group(0) @binding(0) var image: texture_storage_2d<${format}, ${access.store}>;
      @compute @workgroup_size(1) fn main() { textureStore(image, vec2u(1, 0), ${access.copies ? 'textureLoad(image, vec2u(0, 0))' : wgslValue(kind)}); }`;
    if (access.copies) device.queue.writeTexture({ texture }, Uint8Array.from(encode(format)), {}, [1, 1]);
    compute(device, store, [view]);
    const bytes = await texels(device, texture), size = bytes.length / 2;
    assert.deepEqual(bytes.slice(size), encode(format), `${format}: what a shader stored`);
    if (!access.load) continue;
    compute(device, `@group(0) @binding(0) var image: texture_storage_2d<${format}, ${access.load}>;
      @group(0) @binding(1) var<storage, read_write> loaded: ${type};
      @compute @workgroup_size(1) fn main() { loaded = textureLoad(image, vec2u(1, 0)); }`, [view, loaded]);
    const Values = { uint: Uint32Array, sint: Int32Array }[kind] ?? Float32Array;
    const expected = VALUES[kind].map((value, i) => (i < channels ? value : i === 3 ? 1 : 0)); // what a texel lacks
    const actual = [...new Values(Uint32Array.from(await readWords(device, loaded.buffer)).buffer)];
    actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-6, `${format}: loaded ${actual}`));
  }
}

const withCapability = (feature, letter) => Object.values(TEXTURE_FORMATS).filter(({ feature: own, caps, extra }) =>
  (own === feature && caps.includes(letter)) || extra?.[feature]?.includes(letter)).map(({ name }) => name);

const ADD = Object.freeze({ operation: 'add', srcFactor: 'one', dstFactor: 'one' });

/** Render the values to each format: blended with zero, and multisampled and resolved where the format can. */
async function renders(device, feature) {
  for (const format of withCapability(feature, 'R')) {
    const kind = kindOf(format), info = TEXTURE_FORMATS[format], capabilities = info.caps + (info.extra?.[feature] ?? '');
    const code = `${FULL_TRIANGLE} @fragment fn fragment() -> @location(0) ${TYPES[kind] ?? 'vec4f'} { return ${wgslValue(kind)}; }`;
    const blend = capabilities.includes('B') ? { color: ADD, alpha: ADD } : undefined;
    assert.deepEqual(await draw(device, code, { size: [1, 1], format, blend }), encode(format), `${format}: rendered`);
    if (!capabilities.includes('S')) continue;
    assert.deepEqual(await draw(device, code, { size: [1, 1], format, blend, sampleCount: 4, isResolved: true }), encode(format), `${format}: resolved`);
  }
}

const CASES = {
  async 'shader-f16'(device) {
    const halves = storage(device, Uint16Array.of(0x3e00, 0xc080, 0x7bff, 0x0001)); // 1.5, -2.25, 65504 and the smallest one
    const uniform = storage(device, Uint16Array.of(0x3c00, 0x4000, 0x4200, 0x3800)), result = storage(device, new Uint32Array(6));
    compute(device, `enable f16;
      struct Uniform { v: vec3<f16>, s: f16 }
      @group(0) @binding(0) var<storage, read_write> h: array<f16, 4>;
      @group(0) @binding(1) var<uniform> u: Uniform;
      @group(0) @binding(2) var<storage, read_write> result: array<f32, 6>;
      @compute @workgroup_size(1) fn main() {
        result[0] = f32(h[0] * h[1]);
        result[1] = f32(h[2]);
        result[2] = f32(h[3]);
        result[3] = f32(dot(u.v, vec3<f16>(1.0h, 10.0h, 100.0h)));
        result[4] = f32(f16(0.1)); // rounded to 11 bits
        result[5] = f32(u.s);
        h[0] = h[1] + 0.25h;
        h[3] = f16(3.0);
      }`, [halves, uniform, result]);
    const values = [...new Float32Array(Uint32Array.from(await readWords(device, result.buffer)).buffer)];
    assert.deepEqual(values, [-3.375, 65504, 2 ** -24, 321, 1638 / 2 ** 14, 0.5]);
    assert.deepEqual(await readWords(device, halves.buffer), [0xc080c000, 0x42007bff]);
    // Immediates, of which this pipeline has fewer than the 16 bytes of a row.
    const module = device.createShaderModule({ code: `enable f16; requires immediate_address_space;
      var<immediate> i: vec4<f16>;
      @group(0) @binding(0) var<storage, read_write> sum: f32;
      @compute @workgroup_size(1) fn main() { sum = f32(dot(i, vec4<f16>(1.0h, 10.0h, 100.0h, 0.0h))); }` });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } }), sum = storage(device, new Uint32Array(1));
    submit(device, encoder => {
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group(device, pipeline, [sum]));
      pass.setImmediates(0, Uint16Array.of(0x3c00, 0x4000, 0x4200, 0x4400));
      pass.dispatchWorkgroups(1);
      pass.end();
    });
    assert.equal(new Float32Array(Uint32Array.from(await readWords(device, sum.buffer)).buffer)[0], 321);
  },

  async 'clip-distances'(device) {
    const code = `enable clip_distances;
      struct Out { @builtin(position) position: vec4f, @builtin(clip_distances) clip: array<f32, 2> }
      ${CORNER}
      @vertex fn vertex(@builtin(vertex_index) i: u32) -> Out {
        var out: Out;
        out.position = corner(i);
        out.clip[0] = out.position.x; // keeps the right half
        out.clip[1] = 0.5 - out.position.y; // drops the top row
        return out;
      }
      @fragment fn fragment() -> @location(0) vec4f { return vec4f(1.0); }`;
    assert.deepEqual(picture(await draw(device, code), 4), ['....', '..##', '..##', '..##']);
  },

  async 'dual-source-blending'(device) {
    const code = `enable dual_source_blending; ${FULL_TRIANGLE}
      struct Out { @location(0) @blend_src(0) color: vec4f, @location(0) @blend_src(1) factor: vec4f }
      @fragment fn fragment() -> Out { return Out(vec4f(1.0, 0.0, 1.0, 1.0), vec4f(0.2, 0.6, 1.0, 0.4)); }`;
    const mix = { operation: 'add', srcFactor: 'src1', dstFactor: 'one-minus-src1' }, alpha = { operation: 'add', srcFactor: 'src1-alpha', dstFactor: 'zero' };
    assert.deepEqual(await draw(device, code, { size: [1, 1], blend: { color: mix, alpha }, clearValue: [0, 1, 0, 1] }), [51, 102, 255, 102]);
  },

  async 'primitive-index'(device) {
    // Four columns, each a quad of two triangles. The number starts again for each instance, which fills one row.
    const code = `enable primitive_index;
      @vertex fn vertex(@builtin(vertex_index) i: u32, @builtin(instance_index) row: u32) -> @builtin(position) vec4f {
        let x = f32(i / 6u) + array(0.0, 1.0, 0.0, 0.0, 1.0, 1.0)[i % 6u];
        let y = f32(row) + array(0.0, 0.0, 1.0, 1.0, 0.0, 1.0)[i % 6u];
        return vec4f(x / 2.0 - 1.0, 1.0 - y, 0.0, 1.0);
      }
      @fragment fn fragment(@builtin(primitive_index) i: u32) -> @location(0) vec4f { return vec4f(f32(i / 2u) / 255.0, 0.0, 0.0, 1.0); }`;
    const bytes = await draw(device, code, { size: [4, 2], count: 24, instances: 2 });
    assert.deepEqual(bytes.filter((_, i) => i % 4 === 0), [0, 1, 2, 3, 0, 1, 2, 3]);
  },

  async subgroups(device) {
    const COUNT = 128, FIELDS = 12, result = storage(device, new Uint32Array(COUNT * FIELDS));
    compute(device, `enable subgroups;
      struct Row { size: u32, id: u32, first: u32, sum: u32, before: u32, most: u32, ballot: u32, all: u32, any: u32, next: u32, across: u32, vector: u32 }
      @group(0) @binding(0) var<storage, read_write> rows: array<Row, ${COUNT}>;
      @compute @workgroup_size(${COUNT}) fn main(@builtin(local_invocation_index) i: u32, @builtin(subgroup_size) size: u32, @builtin(subgroup_invocation_id) id: u32) {
        let bits = countOneBits(subgroupBallot(true));
        rows[i] = Row(size, id, subgroupBroadcastFirst(i), subgroupAdd(i), subgroupExclusiveAdd(1u), subgroupMax(i), bits.x + bits.y + bits.z + bits.w,
          u32(subgroupAll(i < ${COUNT}u)), u32(subgroupAny(i == 5u)), subgroupShuffleXor(i, 1u), quadSwapX(i), subgroupMin(vec2u(i, ${COUNT}u - i)).y);
      }`, [result]);
    const words = await readWords(device, result.buffer), groups = new Map();
    for (let i = 0; i < COUNT; i++) {
      const [size, id, first, sum, before, most, ballot, all, any, next, across, vector] = words.slice(i * FIELDS, (i + 1) * FIELDS);
      const members = groups.get(first) ?? [];
      groups.set(first, members);
      members[id] = { i, size, sum, before, most, ballot, all, any, next, across, vector };
    }
    const { subgroupMinSize, subgroupMaxSize } = device.adapterInfo;
    for (const members of groups.values()) {
      const numbers = members.map(({ i }) => i);
      assert.equal(Object.keys(members).length, members[0].size, 'these workgroups fill every subgroup');
      for (const [id, member] of members.entries()) {
        assert.ok(member.size >= subgroupMinSize && member.size <= subgroupMaxSize, `size ${member.size}`);
        assert.deepEqual(member, { i: member.i, size: members.length, sum: numbers.reduce((a, b) => a + b), before: id, most: Math.max(...numbers),
          ballot: members.length, all: 1, any: Number(numbers.includes(5)), next: numbers[id ^ 1], across: numbers[id ^ 1], vector: COUNT - Math.max(...numbers) });
      }
    }
    assert.equal([...groups.values()].flat().length, COUNT);
    // Every subgroup has its own number below their count.
    const named = storage(device, new Uint32Array(COUNT * 3));
    compute(device, `enable subgroups; requires subgroup_id;
      @group(0) @binding(0) var<storage, read_write> named: array<array<u32, 3>, ${COUNT}>;
      @compute @workgroup_size(${COUNT}) fn main(@builtin(local_invocation_index) i: u32, @builtin(subgroup_id) id: u32, @builtin(num_subgroups) count: u32) {
        named[i] = array(subgroupBroadcastFirst(i), id, count);
      }`, [named]);
    const rows = await readWords(device, named.buffer), ids = new Map();
    for (let i = 0; i < rows.length; i += 3) {
      assert.equal(ids.get(rows[i]) ?? rows[i + 1], rows[i + 1], 'one number for the whole subgroup');
      ids.set(rows[i], rows[i + 1]);
      assert.equal(rows[i + 2], groups.size, 'the number of subgroups');
    }
    assert.deepEqual([...ids.values()].sort((a, b) => a - b), Array.from(groups.keys(), (_, i) => i));
    // In a fragment shader the neighbor in the same quad is one pixel to the side.
    const pixels = await draw(device, `enable subgroups; ${FULL_TRIANGLE}
      @fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f { return vec4f(quadSwapX(floor(at.x)) / 255.0, quadSwapY(floor(at.y)) / 255.0, 0.0, 1.0); }`);
    const swapped = [1, 0, 3, 2];
    assert.deepEqual(pixels.filter((_, i) => i % 4 < 2), swapped.flatMap(y => swapped.flatMap(x => [x, y])));
  },

  async 'bgra8unorm-storage'(device) {
    const texture = device.createTexture({ size: [1, 1], format: 'bgra8unorm', usage: T.STORAGE_BINDING | T.COPY_SRC });
    compute(device, `@group(0) @binding(0) var image: texture_storage_2d<bgra8unorm, write>;
      @compute @workgroup_size(1) fn main() { textureStore(image, vec2u(0), vec4f(1.0, 0.2, 0.0, 0.4)); }`, [texture.createView()]);
    assert.deepEqual(await texels(device, texture), [0, 51, 255, 102]);
  },

  async 'texture-formats-tier1'(device) {
    await storesAndLoads(device, withCapability('texture-formats-tier1', 'W'), { access: { store: 'write', load: 'read' } });
    await renders(device, 'texture-formats-tier1');
  },

  async 'texture-formats-tier2'(device) {
    await storesAndLoads(device, withCapability('texture-formats-tier2', 'X'), { access: { store: 'read_write', load: 'read_write', copies: true } });
  },
};

export { CASES as SHADER_FEATURE_CASES };
