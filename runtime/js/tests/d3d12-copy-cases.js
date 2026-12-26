// Texture copies, checked byte for byte against a plain model of the WebGPU rules. The fake and a real device run them.
import assert from 'node:assert/strict';
import { copyBlockBytes } from '../texture-formats.js';
import { C, createBuffer, createTexture, readBytes, submit } from './d3d12-fixture.js';

const random = (seed) => () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32; };
const mip = (size, level) => Math.max(1, size >> level);

/** Tight bytes per mip level, all layers or depth slices after each other. */
class TextureModel {
  constructor(texture) {
    this.texture = texture;
    this.levels = Array.from({ length: texture.mipLevelCount }, (_, level) => {
      const { blockWidth, blockHeight, bytes } = texture.info, columns = Math.ceil(mip(texture.width, level) / blockWidth), rows = Math.ceil(mip(texture.height, level) / blockHeight);
      const depth = texture.is3D ? mip(texture.depth, level) : texture.slices;
      return { columns, rows, depth, bytes: new Uint8Array(columns * rows * depth * bytes) };
    });
  }

  /** Visit each row of blocks in a region as (offset here, row, image). */
  rows({ mipLevel, x, y, z, width, height, depth }, visit) {
    const { blockWidth, blockHeight, bytes } = this.texture.info, { columns, rows } = this.levels[mipLevel];
    for (let k = 0; k < depth; k++) {
      for (let j = 0; j < Math.ceil(height / blockHeight); j++) visit((((z + k) * rows + y / blockHeight + j) * columns + x / blockWidth) * bytes, j, k, Math.ceil(width / blockWidth) * bytes);
    }
  }
}

function randomRegion(next, { info, is3D, slices, depth: fullDepth, width: fullWidth, height: fullHeight, mipLevelCount }) {
  const pick = (count) => Math.floor(next() * count), mipLevel = pick(mipLevelCount), { blockWidth, blockHeight } = info;
  const span = (size, block) => { const blocks = Math.ceil(size / block), start = pick(blocks), count = 1 + pick(blocks - start); return [start * block, count * block]; };
  const [x, width] = span(mip(fullWidth, mipLevel), blockWidth), [y, height] = span(mip(fullHeight, mipLevel), blockHeight);
  const [z, depth] = span(is3D ? mip(fullDepth, mipLevel) : slices, 1);
  return { mipLevel, aspect: 'all', x, y, z, width, height, depth };
}

const COLOR_CASES = Object.freeze( [['r8unorm', [300, 7, 3]], ['rgba8unorm', [70, 9, 2], { mipLevelCount: 3 }], ['rg16float', [65, 5, 4], { dimension: '3d', mipLevelCount: 2 }],
  ['rgba32float', [40, 6, 2]], ['bc1-rgba-unorm', [64, 20, 2], { mipLevelCount: 4 }], ['bc7-rgba-unorm', [60, 12, 1], { mipLevelCount: 4 }], ['r32uint', [130, 1, 1], { dimension: '1d' }],
  ['rgba8unorm', [70, 9, 2], { mipLevelCount: 2, usage: 0x17 }]]);

/** Sixty random copies between two textures and a buffer, then every byte of all three. */
async function copyColors(driver, [format, size, rest]) {
  const next = random(format.length * 7919 + size[0]), pick = (count) => Math.floor(next() * count);
  const pair = [0, 1].map(() => createTexture(driver, format, size, rest)), models = pair.map((texture) => new TextureModel(texture));
  const { info } = pair[0], length = 1 << 18, buffer = createBuffer(driver, length), bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = 1 + pick(255);
  driver.writeBuffer(buffer, 0, bytes);
  for (let step = 0; step < 60; step++) {
    const which = pick(2), texture = pair[which], model = models[which], region = randomRegion(next, texture);
    const rows = Math.ceil(region.height / info.blockHeight), row = Math.ceil(region.width / info.blockWidth) * copyBlockBytes(info, 'all');
    const bytesPerRow = (Math.ceil(row / 256) + pick(2)) * 256, rowsPerImage = rows + pick(3), offset = pick(100) * info.bytes;
    const copy = { ...region, texture, buffer, offset, bytesPerRow, rowsPerImage };
    const level = model.levels[region.mipLevel].bytes, place = (j, k) => offset + (k * rowsPerImage + j) * bytesPerRow;
    switch (pick(4)) {
      case 0:
        submit(driver, C.COPY_BUFFER_TO_TEXTURE, copy);
        model.rows(region, (at, j, k, count) => level.set(bytes.subarray(place(j, k), place(j, k) + count), at));
        break;
      case 1:
        submit(driver, C.COPY_TEXTURE_TO_BUFFER, copy);
        model.rows(region, (at, j, k, count) => bytes.set(level.subarray(at, at + count), place(j, k)));
        break;
      case 2: {
        const pitch = row + pick(40), start = pick(9), data = Uint8Array.from({ length: start + pitch * rowsPerImage * region.depth }, () => pick(256));
        driver.writeTexture({ ...region, texture }, data, { offset: start, bytesPerRow: pitch, rowsPerImage });
        model.rows(region, (at, j, k, count) => { const from = start + (k * rowsPerImage + j) * pitch; level.set(data.subarray(from, from + count), at); });
        break;
      }
      default: {
        const other = models[1 - which], { mipLevel, x, y, z, width, height, depth } = region, side = { mipLevel, aspect: 'all', x, y, z };
        submit(driver, C.COPY_TEXTURE_TO_TEXTURE, { source: { texture, ...side }, destination: { texture: pair[1 - which], ...side }, width, height, depth });
        model.rows(region, (at, j, k, count) => other.levels[mipLevel].bytes.set(level.subarray(at, at + count), at));
      }
    }
  }
  assert.deepEqual(Buffer.compare(await readBytes(driver, buffer, length), bytes), 0, 'buffer, with the bytes between rows');
  for (const [i, { levels }] of models.entries()) {
    for (const [mipLevel, { bytes: expected, columns, rows, depth }] of levels.entries()) {
      const bytesPerRow = Math.ceil(columns * info.bytes / 256) * 256, out = createBuffer(driver, bytesPerRow * rows * depth);
      submit(driver, C.COPY_TEXTURE_TO_BUFFER, { texture: pair[i], mipLevel, aspect: 'all', x: 0, y: 0, z: 0, width: columns * info.blockWidth, height: rows * info.blockHeight, depth,
        buffer: out, offset: 0, bytesPerRow, rowsPerImage: rows });
      const all = await readBytes(driver, out, bytesPerRow * rows * depth);
      const tight = Buffer.concat(Array.from({ length: rows * depth }, (_, y) => all.subarray(y * bytesPerRow, y * bytesPerRow + columns * info.bytes)));
      assert.equal(Buffer.compare(tight, expected), 0, `texture ${i} mip ${mipLevel}`);
    }
  }
}

/** Offsets that D3D12 cannot place, so the data goes through aligned memory. */
async function copyDepthStencil(driver) {
  for (const [format, aspect, bytes] of [['depth16unorm', 'depth-only', 2], ['depth24plus-stencil8', 'stencil-only', 1], ['stencil8', 'all', 1]]) {
    const texture = createTexture(driver, format, [5, 3, 3]), buffer = createBuffer(driver, 8192), size = { x: 0, y: 0, z: 0, width: 5, height: 3, depth: 3 };
    const data = Uint8Array.from({ length: 8192 }, (_, i) => i * 7 + 1), layout = { bytesPerRow: 256, rowsPerImage: 3 };
    driver.writeBuffer(buffer, 0, data);
    const copy = { texture, mipLevel: 0, aspect, ...size, buffer, ...layout };
    submit(driver, C.COPY_BUFFER_TO_TEXTURE, { ...copy, offset: 4 }, C.COPY_TEXTURE_TO_BUFFER, { ...copy, offset: 4100 });
    for (let i = 0; i < 9; i++) data.copyWithin(4100 + i * 256, 4 + i * 256, 4 + i * 256 + 5 * bytes);
    assert.equal(Buffer.compare(await readBytes(driver, buffer, 8192), data), 0, format);
    const fresh = createTexture(driver, format, [5, 3, 3]);
    submit(driver, C.COPY_TEXTURE_TO_TEXTURE, { source: { texture, mipLevel: 0, aspect: 'all', x: 0, y: 0, z: 1 }, destination: { texture: fresh, mipLevel: 0, aspect: 'all', x: 0, y: 0, z: 0 }, width: 5, height: 3, depth: 1 },
      C.COPY_TEXTURE_TO_BUFFER, { ...copy, texture: fresh, offset: 0 });
    for (let i = 0; i < 9; i++) for (let k = 0; k < 5 * bytes; k++) data[i * 256 + k] = i < 3 ? data[4100 + (i + 3) * 256 + k] : 0;
    assert.equal(Buffer.compare(await readBytes(driver, buffer, 2304), data.subarray(0, 2304)), 0, `${format} copied, and zero where nothing was`);
  }
}

const COPY_CASES = Object.freeze([
  ...COLOR_CASES.map((row) => [`copies of ${row[0]} ${row[1].join('x')} ${row[2]?.dimension ?? '2d'}${row[2]?.usage ? ' as attachment' : ''}, at any offset`,
    (driver) => copyColors(driver, row)]),
  ['depth and stencil copies at offsets D3D12 cannot place', copyDepthStencil],
]);

export { COPY_CASES };
