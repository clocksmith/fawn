// Exact bytes of texture contents, copies, views and samplers. Run it as metal-driver.test.js says.
import assert from 'node:assert/strict';
import { TEXTURE_FORMATS } from './metal-formats.js';
import { copyBlockBytes } from './texture-formats.js';
import { C, createBuffer, createSampler, createTexture, createView, readBytes, run, runMetal, submit, withDriver } from './tests/metal-fixture.js';

const pattern = (length, seed) => Uint8Array.from({ length }, (_, i) => (i * 31 + (i >> 8) * 7 + seed) & 255);
const at = (texture, rest = {}) => ({ texture, mipLevel: 0, aspect: 'all', x: 0, y: 0, z: 0, ...rest });

/** Read a region as tight rows. Copies use a 256-byte pitch, as WebGPU requires. */
async function readTexture(driver, texture, region) {
  const place = { ...at(texture), width: 1, height: 1, depth: 1, ...region };
  const bytesPerBlock = copyBlockBytes(texture.info, place.aspect), { blockWidth, blockHeight } = texture.info;
  const row = Math.ceil(place.width / blockWidth) * bytesPerBlock, rowsPerImage = Math.ceil(place.height / blockHeight);
  const bytesPerRow = Math.ceil(row / 256) * 256, buffer = createBuffer(driver, bytesPerRow * rowsPerImage * place.depth);
  submit(driver, C.COPY_TEXTURE_TO_BUFFER, { ...place, buffer, offset: 0, bytesPerRow, rowsPerImage });
  const padded = await readBytes(driver, buffer, bytesPerRow * rowsPerImage * place.depth);
  driver.destroyBuffer(buffer);
  const rows = Array.from({ length: rowsPerImage * place.depth }, (_, i) => padded.subarray(i * bytesPerRow, i * bytesPerRow + row));
  return Uint8Array.from(rows.flatMap((bytes) => [...bytes]));
}

run('every format keeps its bytes through writes, mips, layers and partial copies', async () => {
  await withDriver(async (driver) => {
    let checked = 0;
    for (const info of Object.values(TEXTURE_FORMATS)) {
      const aspects = info.hasColor ? ['all'] : [info.depth?.copyDestination && 'depth-only', info.stencil && 'stencil-only'].filter(Boolean);
      for (const aspect of aspects) {
        const { blockWidth: bw, blockHeight: bh } = info, block = copyBlockBytes(info, aspect);
        const texture = createTexture(driver, info.name, [8 * bw, 4 * bh, 2], { mipLevelCount: 2, usage: 0x7 });
        const write = (region, seed) => {
          const row = region.width / bw * block, rows = region.height / bh;
          const bytes = pattern(row * rows * region.depth, seed);
          driver.writeTexture({ ...at(texture, { aspect }), ...region }, bytes, { offset: 0, bytesPerRow: row, rowsPerImage: rows });
          return bytes;
        };
        const whole = { z: 0, width: 8 * bw, height: 4 * bh, depth: 2 }, layer = { mipLevel: 1, z: 1, width: 4 * bw, height: 2 * bh, depth: 1 };
        const base = write(whole, 3), mip = write(layer, 90);
        assert.deepEqual(await readTexture(driver, texture, { aspect, ...whole }), base, `${info.name} ${aspect}`);
        assert.deepEqual(await readTexture(driver, texture, { aspect, ...layer }), mip, `${info.name} ${aspect} mip 1`);
        assert.ok((await readTexture(driver, texture, { aspect, ...layer, z: 0 })).every((byte) => byte === 0), `${info.name} unwritten layer`);
        if (info.hasColor) {
          const patch = { x: 2 * bw, y: bh, z: 1, width: 3 * bw, height: 2 * bh, depth: 1 }, bytes = write(patch, 200), row = 8 * block;
          const expected = base.slice(row * 4);
          for (let y = 0; y < 2; y++) expected.set(bytes.subarray(y * 3 * block, (y + 1) * 3 * block), (y + 1) * row + 2 * block);
          assert.deepEqual(await readTexture(driver, texture, { aspect, ...whole, z: 1, depth: 1 }), expected, `${info.name} patch`);
        }
        driver.destroyTexture(texture);
        checked++;
      }
    }
    assert.equal(checked, 99); // 95 color and compressed formats, depth16unorm, and three stencil aspects
  });
});

run('a partial write to a new texture leaves zeros around it, also in 3D', async () => {
  await withDriver(async (driver) => {
    const texture = createTexture(driver, 'r8unorm', [4, 4, 4], { dimension: '3d', mipLevelCount: 2, usage: 0x7 });
    driver.writeTexture({ ...at(texture, { x: 1, y: 2, z: 3 }), width: 2, height: 1, depth: 1 }, Uint8Array.of(7, 8), { offset: 0, bytesPerRow: 2, rowsPerImage: 1 });
    const expected = new Uint8Array(64);
    expected.set([7, 8], 3 * 16 + 2 * 4 + 1);
    assert.deepEqual(await readTexture(driver, texture, { width: 4, height: 4, depth: 4 }), expected);
    assert.deepEqual(await readTexture(driver, texture, { mipLevel: 1, width: 2, height: 2, depth: 2 }), new Uint8Array(8));
    assert.deepEqual(await readTexture(driver, createTexture(driver, 'depth32float', [3, 2]), { aspect: 'depth-only', width: 3, height: 2 }), new Uint8Array(24));
  });
});

run('odd row strides, offsets and strides wider than Metal allows', async () => {
  await withDriver(async (driver) => {
    const texture = createTexture(driver, 'rgba8unorm', [2, 2, 2], { usage: 0x7 });
    const bytes = pattern(200, 1), layout = { offset: 5, bytesPerRow: 11, rowsPerImage: 3 };
    driver.writeTexture({ ...at(texture), width: 2, height: 2, depth: 2 }, bytes, layout);
    const expected = [0, 1].flatMap((z) => [0, 1].flatMap((y) => [...bytes.subarray(5 + z * 33 + y * 11, 13 + z * 33 + y * 11)]));
    assert.deepEqual([...await readTexture(driver, texture, { width: 2, height: 2, depth: 2 })], expected);
    // 128 KiB per row is twice what a 16384-texel RGBA8 row holds.
    const wide = createBuffer(driver, 131072 * 5), narrow = createTexture(driver, 'rgba8unorm', [2, 2, 2], { usage: 0x7 });
    const copy = { ...at(texture), width: 2, height: 2, depth: 2, buffer: wide, offset: 0, bytesPerRow: 131072, rowsPerImage: 2 };
    submit(driver, C.COPY_TEXTURE_TO_BUFFER, copy, C.COPY_BUFFER_TO_TEXTURE, { ...copy, texture: narrow });
    assert.deepEqual([...await readTexture(driver, narrow, { width: 2, height: 2, depth: 2 })], expected);
  });
});

run('texture copies between arrays, 3D, sRGB twins and compressed edges', async () => {
  await withDriver(async (driver) => {
    const array = createTexture(driver, 'rgba8unorm', [4, 2, 3], { usage: 0x7 });
    const volume = createTexture(driver, 'rgba8unorm-srgb', [4, 2, 3], { dimension: '3d', usage: 0x7 });
    const again = createTexture(driver, 'rgba8unorm', [4, 2, 3], { usage: 0x7 }), bytes = pattern(96, 17);
    driver.writeTexture({ ...at(array), width: 4, height: 2, depth: 3 }, bytes, { offset: 0, bytesPerRow: 16, rowsPerImage: 2 });
    submit(driver, C.COPY_TEXTURE_TO_TEXTURE, { source: at(array, { z: 1 }), destination: at(volume, { z: 1 }), width: 4, height: 2, depth: 2 },
      C.COPY_TEXTURE_TO_TEXTURE, { source: at(volume), destination: at(again), width: 4, height: 2, depth: 3 });
    const expected = Uint8Array.from(bytes, (byte, i) => (i < 32 ? 0 : byte));
    assert.deepEqual(await readTexture(driver, volume, { width: 4, height: 2, depth: 3 }), expected);
    assert.deepEqual(await readTexture(driver, again, { width: 4, height: 2, depth: 3 }), expected);

    // These mips are 6x6 and 5x5 texels in 2x2 blocks. An 8x8 texture has the same four blocks in full.
    const small = createTexture(driver, 'bc1-rgba-unorm', [12, 12], { mipLevelCount: 2, usage: 0x7 });
    const uneven = createTexture(driver, 'bc1-rgba-unorm', [20, 20], { mipLevelCount: 3, usage: 0x7 });
    const full = createTexture(driver, 'bc1-rgba-unorm', [8, 8], { usage: 0x7 }), blocks = pattern(32, 5);
    driver.writeTexture({ ...at(full), width: 8, height: 8, depth: 1 }, blocks, { offset: 0, bytesPerRow: 16, rowsPerImage: 2 });
    for (const [target, mipLevel] of [[small, 1], [uneven, 2]]) {
      submit(driver, C.COPY_TEXTURE_TO_TEXTURE, { source: at(full), destination: at(target, { mipLevel }), width: 8, height: 8, depth: 1 });
      assert.deepEqual(await readTexture(driver, target, { mipLevel, width: 8, height: 8 }), blocks, `mip ${mipLevel}`);
    }
  });
});

const floats = (bytes) => [...new Float32Array(bytes.buffer)];

run('views: swizzle, one mip and layer, cube faces, stencil and sRGB', async () => {
  await withDriver(async (driver) => {
    const out = createBuffer(driver, 96), output = { kind: 'buffer', buffer: out };
    const texel = createTexture(driver, 'rgba8unorm', [1, 1], { usage: 0x6 });
    driver.writeTexture({ ...at(texel), width: 1, height: 1, depth: 1 }, Uint8Array.of(0, 51, 102, 255), { offset: 0, bytesPerRow: 4, rowsPerImage: 1 });
    const load = 'device float4 *o [[buffer(0)]], texture2d<float> t [[texture(0)]]) { o[0] = t.read(uint2(0)); }';
    const read = async (view) => {
      runMetal(driver, load, [output, { kind: 'texture', view }]);
      return floats(await readBytes(driver, out, 16)).map((value) => Math.round(value * 255));
    };
    // Spec: the view's red is the texture's blue, then alpha, zero and red.
    assert.deepEqual(await read(createView(driver, texel, { swizzle: 'ba0r' })), [102, 255, 0, 0]);
    assert.deepEqual(await read(createView(driver, texel, { swizzle: '1grb' })), [255, 51, 0, 102]);
    // 51/255 and 102/255 in sRGB are 0.0331 and 0.1329 in linear light.
    assert.deepEqual(await read(createView(driver, texel, { format: 'rgba8unorm-srgb' })), [0, 8, 34, 255]);

    const faces = createTexture(driver, 'r32float', [2, 2, 7], { mipLevelCount: 2, usage: 0x6 });
    driver.writeTexture({ ...at(faces, { mipLevel: 1 }), width: 1, height: 1, depth: 7 }, new Uint8Array(Float32Array.of(1, 2, 3, 4, 5, 6, 7).buffer),
      { offset: 0, bytesPerRow: 4, rowsPerImage: 1 });
    runMetal(driver, `device float *o [[buffer(0)]], texturecube<float> c [[texture(0)]], texture2d<float> one [[texture(1)]], sampler s [[sampler(0)]]) {
      const float3 d[6] = {{1,0,0},{-1,0,0},{0,1,0},{0,-1,0},{0,0,1},{0,0,-1}};
      for (int i = 0; i < 6; i++) o[i] = c.sample(s, d[i], level(0)).r;
      o[6] = one.read(uint2(0)).r; }`, [output,
      { kind: 'texture', view: createView(driver, faces, { dimension: 'cube', baseMipLevel: 1, mipLevelCount: 1, baseArrayLayer: 1, arrayLayerCount: 6 }) },
      { kind: 'texture', view: createView(driver, faces, { dimension: '2d', baseMipLevel: 1, mipLevelCount: 1, baseArrayLayer: 3, arrayLayerCount: 1 }) },
      { kind: 'sampler', sampler: createSampler(driver) }]);
    assert.deepEqual(floats(await readBytes(driver, out, 28)), [2, 3, 4, 5, 6, 7, 4]);

    const depth = createTexture(driver, 'depth24plus-stencil8', [1, 1], { usage: 0x6 });
    driver.writeTexture({ ...at(depth, { aspect: 'stencil-only' }), width: 1, height: 1, depth: 1 }, Uint8Array.of(9), { offset: 0, bytesPerRow: 1, rowsPerImage: 1 });
    runMetal(driver, `device float *o [[buffer(0)]], texture2d<uint> s [[texture(0)]], depth2d<float> d [[texture(1)]]) {
      o[0] = s.read(uint2(0)).r; o[1] = d.read(uint2(0)); }`, [output,
      { kind: 'texture', view: createView(driver, depth, { format: 'stencil8', aspect: 'stencil-only' }) },
      { kind: 'texture', view: createView(driver, depth, { format: 'depth24plus', aspect: 'depth-only' }) }]);
    assert.deepEqual(floats(await readBytes(driver, out, 8)), [9, 0]);
  });
});

run('samplers: filters, address modes, comparison and any anisotropy', async () => {
  await withDriver(async (driver) => {
    const out = createBuffer(driver, 64), output = { kind: 'buffer', buffer: out };
    const pair = createTexture(driver, 'r32float', [2, 1], { usage: 0x6 });
    const colors = createTexture(driver, 'rgba8unorm', [2, 1], { usage: 0x6 });
    driver.writeTexture({ ...at(pair), width: 2, height: 1, depth: 1 }, new Uint8Array(Float32Array.of(1, 5).buffer), { offset: 0, bytesPerRow: 8, rowsPerImage: 1 });
    driver.writeTexture({ ...at(colors), width: 2, height: 1, depth: 1 }, Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255), { offset: 0, bytesPerRow: 8, rowsPerImage: 1 });
    const sample = async (view, sampler, u) => {
      runMetal(driver, `device float4 *o [[buffer(0)]], texture2d<float> t [[texture(0)]], sampler s [[sampler(0)]]) { o[0] = t.sample(s, float2(${u}, 0.5), level(0)); }`,
        [output, { kind: 'texture', view }, { kind: 'sampler', sampler }]);
      return floats(await readBytes(driver, out, 16));
    };
    const values = createView(driver, pair), picture = createView(driver, colors);
    assert.equal((await sample(values, createSampler(driver, { addressModeU: 'repeat' }), 1.25))[0], 1);
    assert.equal((await sample(values, createSampler(driver, { addressModeU: 'mirror-repeat' }), 1.25))[0], 5);
    assert.equal((await sample(values, createSampler(driver), -3))[0], 1);
    assert.deepEqual(await sample(picture, createSampler(driver, { magFilter: 'linear', minFilter: 'linear' }), 0.5), [0.5, 0, 0.5, 1]);
    for (const maxAnisotropy of [1, 4, 16, 17, 1000]) {
      const sampler = createSampler(driver, { magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy });
      assert.deepEqual(await sample(picture, sampler, 0.75), [0, 0, 1, 1], `anisotropy ${maxAnisotropy}`);
    }
    const depth = createTexture(driver, 'depth16unorm', [1, 1], { usage: 0x6 });
    driver.writeTexture({ ...at(depth, { aspect: 'depth-only' }), width: 1, height: 1, depth: 1 }, new Uint8Array(Uint16Array.of(32768).buffer), { offset: 0, bytesPerRow: 2, rowsPerImage: 1 });
    runMetal(driver, `device float *o [[buffer(0)]], depth2d<float> d [[texture(0)]], sampler s [[sampler(0)]]) {
      o[0] = d.sample_compare(s, float2(0.5), 0.25, level(0)); o[1] = d.sample_compare(s, float2(0.5), 0.75, level(0)); }`,
    [output, { kind: 'texture', view: createView(driver, depth, { aspect: 'depth-only' }) }, { kind: 'sampler', sampler: createSampler(driver, { compare: 'less' }) }]);
    assert.deepEqual(floats(await readBytes(driver, out, 8)), [1, 0]);
  });
});

run('storage textures: zeroed before use, written, and read back in the same invocation', async () => {
  await withDriver(async (driver) => {
    const out = createBuffer(driver, 32), output = { kind: 'buffer', buffer: out };
    for (const [format, value, expected] of [['rgba8unorm', 'float4(1, 0, 1, 1)', [1, 0, 1, 1]], ['r32float', 'float4(3, 0, 0, 1)', [3, 0, 0, 1]]]) {
      const texture = createTexture(driver, format, [2, 1], { usage: 0xf }), view = createView(driver, texture);
      const body = (fence) => `device float4 *o [[buffer(0)]], texture2d<float, access::read_write> t [[texture(0)]]) {
        o[1] = t.read(uint2(1, 0)); t.write(${value}, uint2(0)); ${fence} o[0] = t.read(uint2(0)); }`;
      // Metal needs a fence between a write and a read of the same texel in one thread.
      runMetal(driver, body('t.fence();'), [output, { kind: 'storage-texture', view }]);
      const [r, g, b, a, r1, g1, b1] = floats(await readBytes(driver, out, 32));
      assert.deepEqual([r, g, b, a], expected, format);
      assert.deepEqual([r1, g1, b1], [0, 0, 0], `${format} untouched texel`);
      const fresh = createView(driver, createTexture(driver, format, [2, 1], { usage: 0xf }));
      runMetal(driver, body(''), [output, { kind: 'storage-texture', view: fresh }]);
      console.log(`# ${format} without a fence reads ${floats(await readBytes(driver, out, 16))}`);
    }
  });
});

const UNKNOWN_COMMAND = 9999;

run('a failed submission forgets the clears it recorded', async () => {
  await withDriver(async (driver) => {
    const texture = createTexture(driver, 'r8unorm', [4, 1], { usage: 0x7 }), buffer = createBuffer(driver, 256);
    const copy = { ...at(texture), width: 4, height: 1, depth: 1, buffer, offset: 0, bytesPerRow: 256, rowsPerImage: 1 };
    assert.throws(() => submit(driver, C.COPY_TEXTURE_TO_BUFFER, copy, UNKNOWN_COMMAND), { code: 'DOE_JS_UNSUPPORTED' });
    assert.equal(texture.missing, 1);
    assert.deepEqual(await readTexture(driver, texture, { width: 4 }), new Uint8Array(4));
    assert.equal(texture.missing, 0);
  });
});
