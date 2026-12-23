// Copies between buffers and textures.
//
// Metal wants logical sizes at the edge of a small compressed mip, where WebGPU gives whole blocks. It also limits the
// bytes per row by the widest texture, copies one array slice per call, and copies between equal formats only.
import { aspectBits, blitOption, mipSize } from './metal-images.js';
import { copyBlockBytes } from './metal-formats.js';
import { OP } from './metal-stream.js';

const MAX_WIDTH = 16384, MAX_WIDTH_3D = 2048;

/** True when a region covers its whole mip level (of each slice it names). */
function coversMip(texture, { mipLevel, x, y, z, width, height, depth }) {
  return x === 0 && y === 0 && width >= mipSize(texture.width, mipLevel) && height >= mipSize(texture.height, mipLevel) &&
    (!texture.is3D || (z === 0 && depth === mipSize(texture.depth, mipLevel)));
}

const firstSlice = (texture, z) => (texture.is3D ? 0 : z);
const sliceCount = (texture, depth) => (texture.is3D ? 1 : depth);

function largestRow({ is3D, info }, blockBytes) {
  return Math.floor((is3D ? MAX_WIDTH_3D : MAX_WIDTH) / info.blockWidth) * blockBytes;
}

class MetalCopies {
  constructor(queue, images) {
    this.queue = queue;
    this.images = images;
  }

  /** `region` is a buffer copy of DRIVER.md. `buffer` overrides its buffer handle for staged data. */
  bufferTexture(isUpload, region, buffer, offset) {
    const { texture, mipLevel, aspect, x, y, z, depth, bytesPerRow, rowsPerImage } = region;
    const { info } = texture, { stream, serial } = this.queue;
    const slice = firstSlice(texture, z), slices = sliceCount(texture, depth), bits = aspectBits(texture, aspect);
    if (!isUpload || !coversMip(texture, region)) this.images.ensure(texture, mipLevel, slice, slices, bits);
    if (isUpload) this.images.mark(texture, mipLevel, slice, slices, bits);
    texture.use = serial;

    const op = isUpload ? OP.BUFFER_TO_TEXTURE : OP.TEXTURE_TO_BUFFER, option = blitOption(texture, aspect);
    const width = Math.min(region.width, mipSize(texture.width, mipLevel) - x);
    const height = Math.min(region.height, mipSize(texture.height, mipLevel) - y);
    const blockBytes = copyBlockBytes(info, aspect), image = bytesPerRow * rowsPerImage;
    if (bytesPerRow <= largestRow(texture, blockBytes)) {
      if (texture.is3D) {
        stream.bufferTexture(op, buffer, offset, bytesPerRow, image, texture.handle, 0, mipLevel, x, y, z, width, height, depth, option);
        return;
      }
      for (let i = 0; i < depth; i++) {
        stream.bufferTexture(op, buffer, offset + i * image, bytesPerRow, image, texture.handle, z + i, mipLevel,
          x, y, 0, width, height, 1, option);
      }
      return;
    }
    // The padding is too wide for Metal, so copy one row of blocks at a time.
    const row = Math.ceil(width / info.blockWidth) * blockBytes;
    for (let i = 0; i < depth; i++) {
      for (let top = 0, at = offset + i * image; top < height; top += info.blockHeight, at += bytesPerRow) {
        stream.bufferTexture(op, buffer, at, row, row, texture.handle, texture.is3D ? 0 : z + i, mipLevel,
          x, y + top, texture.is3D ? z + i : 0, width, Math.min(info.blockHeight, height - top), 1, option);
      }
    }
  }

  textureTexture({ source, destination, width, height, depth }) {
    const from = source.texture, to = destination.texture, { images, queue } = this;
    images.ensure(from, source.mipLevel, firstSlice(from, source.z), sliceCount(from, depth), from.aspects);
    const slice = firstSlice(to, destination.z), slices = sliceCount(to, depth);
    if (!coversMip(to, { ...destination, width, height, depth })) images.ensure(to, destination.mipLevel, slice, slices, to.aspects);
    images.mark(to, destination.mipLevel, slice, slices, to.aspects);
    from.use = to.use = queue.serial;

    const clamp = (side, texture) => [Math.min(width, mipSize(texture.width, side.mipLevel) - side.x),
      Math.min(height, mipSize(texture.height, side.mipLevel) - side.y)];
    const [w, h] = clamp(source, from), [tw, th] = clamp(destination, to);
    if (w !== tw || h !== th) return this.throughBuffer(source, destination, width, height, depth);
    const target = from.metalFormat === to.metalFormat ? to.handle : images.alias(to, from.metalFormat);
    const isBox = from.is3D && to.is3D;
    for (let i = 0; i < (isBox ? 1 : depth); i++) {
      queue.stream.copyTexture(from.handle, from.is3D ? 0 : source.z + i, source.mipLevel, source.x, source.y, from.is3D ? source.z + i : 0,
        target, to.is3D ? 0 : destination.z + i, destination.mipLevel, destination.x, destination.y, to.is3D ? destination.z + i : 0,
        w, h, isBox ? depth : 1);
    }
  }

  /** Compressed edge blocks can have different logical sizes on each side. No single Metal size describes both. */
  throughBuffer(source, destination, width, height, depth) {
    const { info } = source.texture;
    const bytesPerRow = Math.ceil(width / info.blockWidth) * info.bytes, rowsPerImage = Math.ceil(height / info.blockHeight);
    const buffer = this.queue.scratch(bytesPerRow * rowsPerImage * depth);
    const region = { width, height, depth, bytesPerRow, rowsPerImage };
    this.bufferTexture(false, { ...source, ...region }, buffer, 0);
    this.bufferTexture(true, { ...destination, ...region }, buffer, 0);
  }

  /** `destination` is a texture region. The bytes are copied before this returns. */
  write(destination, bytes, { offset, bytesPerRow, rowsPerImage }) {
    const { texture, aspect, width, height, depth } = destination, { info } = texture;
    const blockBytes = copyBlockBytes(info, aspect), rows = Math.ceil(height / info.blockHeight);
    const row = Math.ceil(width / info.blockWidth) * blockBytes, image = bytesPerRow * rowsPerImage;
    const isDirect = bytesPerRow % blockBytes === 0 && bytesPerRow <= 2 * row && rowsPerImage <= 2 * rows;
    let source, layout;
    if (isDirect) {
      layout = { bytesPerRow, rowsPerImage };
      source = bytes.subarray(offset, offset + image * (depth - 1) + bytesPerRow * (rows - 1) + row);
    } else {
      // Drop the padding. Metal cannot take a pitch that splits a texel, and wide padding is not worth copying.
      layout = { bytesPerRow: row, rowsPerImage: rows };
      source = new Uint8Array(row * rows * depth);
      for (let z = 0, to = 0; z < depth; z++) {
        for (let y = 0; y < rows; y++, to += row) {
          const at = offset + z * image + y * bytesPerRow;
          source.set(bytes.subarray(at, at + row), to);
        }
      }
    }
    const staged = this.queue.stage(source);
    this.bufferTexture(true, { ...destination, ...layout }, staged.handle, staged.offset);
  }
}

export { MetalCopies };
