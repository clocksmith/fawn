// Copies between buffers and textures.
//
// D3D12 places texture data in a buffer at multiples of 512 bytes. WebGPU allows any multiple of the block size. The
// distance from the last such place becomes a position inside the copy, which can split it into two columns. Depth,
// stencil and multisampled copies take only whole subresources, so for them the data moves through aligned memory.
import { copyFormat } from './d3d12-formats.js';
import { alignPitch, planesOf, subresource } from './d3d12-images.js';
import { STATE } from './d3d12-states.js';
import { OP } from './d3d12-stream.js';
import { aspectBits, coversMip, firstSlice, sliceCount } from './native-contents.js';
import { TWO_32 } from './native-stream.js';

const PLACEMENT = 512;
const PADDING_KEPT = 1 << 20; // keep at most this much memory for repacking writes
const alignPlacement = (bytes) => Math.ceil(bytes / PLACEMENT) * PLACEMENT;

function copyBlockBytes(info, aspect) {
  if (info.hasColor) return info.bytes;
  return aspect === 'stencil-only' || !info.hasDepth ? info.stencil.bytes : info.depth.bytes;
}

class D3D12Copies {
  constructor(queue, states, images) {
    this.queue = queue;
    this.states = states;
    this.images = images;
    this.repacked = new Uint8Array(0);
  }

  /** `region` is a buffer copy of DRIVER.md. `buffer` is a driver buffer or staging memory. */
  bufferTexture(isUpload, region, buffer, offset) {
    const { texture, mipLevel, aspect, z, depth, bytesPerRow, rowsPerImage } = region, { info } = texture;
    const slice = firstSlice(texture, z), slices = sliceCount(texture, depth), bits = aspectBits(texture, aspect);
    if (!isUpload || !coversMip(texture, region)) this.images.ensure(texture, mipLevel, slice, slices, bits);
    if (isUpload) this.images.mark(texture, mipLevel, slice, slices, bits);
    texture.use = this.queue.serial;

    const image = bytesPerRow * rowsPerImage;
    const isPlaced = info.hasColor || (offset % PLACEMENT === 0 && (depth === 1 || image % PLACEMENT === 0));
    if (isPlaced) this.placed(isUpload, region, buffer, offset, image);
    else this.throughAligned(isUpload, region, buffer, offset, image);
  }

  placed(isUpload, region, buffer, offset, image) {
    const { texture, mipLevel, aspect, x, y, z, width, height, depth, bytesPerRow } = region, { info } = texture;
    const [plane] = planesOf(texture, aspectBits(texture, aspect)), { states, queue: { stream } } = this;
    states.useBuffer(buffer, isUpload ? STATE.COPY_SOURCE : STATE.COPY_TARGET);
    states.useTexture(texture, isUpload ? STATE.COPY_TARGET : STATE.COPY_SOURCE, { level: mipLevel, levels: 1,
      layer: firstSlice(texture, z), layers: sliceCount(texture, depth), planes: [plane] });
    states.flush();

    const format = copyFormat(info, aspect), blockBytes = copyBlockBytes(info, aspect), isWhole = info.hasColor ? 0 : 1;
    const rowTexels = bytesPerRow / blockBytes * info.blockWidth;
    for (let i = 0; i < depth; i++) {
      const at = offset + i * image, start = at - at % PLACEMENT, skipped = at - start;
      const index = subresource(texture, mipLevel, texture.is3D ? 0 : z + i, plane), slice = texture.is3D ? z + i : 0;
      const left = skipped % bytesPerRow / blockBytes * info.blockWidth, top = Math.floor(skipped / bytesPerRow) * info.blockHeight;
      const first = Math.min(width, rowTexels - left);
      const column = (from, across, down, count) => {
        const place = [buffer.handle, start % TWO_32, start / TWO_32, format, across + count, down + height, bytesPerRow];
        if (isUpload) {
          stream.record(OP.BUFFER_TO_TEXTURE, texture.handle, index, ...place, x + from, y, slice, isWhole, across, down, 0, count, height, 1);
        } else {
          stream.record(OP.TEXTURE_TO_BUFFER, ...place, texture.handle, index, across, down, 0, isWhole, x + from, y, slice, count, height, 1);
        }
      };
      column(0, left, top, first);
      if (first < width) column(first, 0, top + info.blockHeight, width - first); // the rest of each row starts one row lower
    }
  }

  throughAligned(isUpload, region, buffer, offset, image) {
    const { height, width, depth, bytesPerRow, texture, aspect } = region, { queue, states } = this;
    const row = width * copyBlockBytes(texture.info, aspect), alignedImage = alignPlacement(bytesPerRow * height);
    const aligned = { handle: queue.scratch(alignedImage * depth), ...states.newBuffer(false) };
    const move = (source, target) => {
      states.useBuffer(source, STATE.COPY_SOURCE);
      states.useBuffer(target, STATE.COPY_TARGET);
      states.flush();
    };
    if (isUpload) {
      move(buffer, aligned);
      for (let i = 0; i < depth; i++) {
        queue.stream.copyBuffer(buffer.handle, offset + i * image, aligned.handle, i * alignedImage, bytesPerRow * (height - 1) + row);
      }
      this.placed(true, region, aligned, 0, alignedImage);
      return;
    }
    this.placed(false, region, aligned, 0, alignedImage);
    move(aligned, buffer);
    for (let i = 0; i < depth; i++) {
      // Row by row, because the bytes between rows must keep their values.
      for (let y = 0; y < height; y++) {
        queue.stream.copyBuffer(aligned.handle, i * alignedImage + y * bytesPerRow, buffer.handle, offset + i * image + y * bytesPerRow, row);
      }
    }
  }

  textureTexture({ source, destination, width, height, depth }) {
    const from = source.texture, to = destination.texture, { images, queue, states } = this;
    const fromSlice = firstSlice(from, source.z), fromSlices = sliceCount(from, depth);
    const slice = firstSlice(to, destination.z), slices = sliceCount(to, depth);
    images.ensure(from, source.mipLevel, fromSlice, fromSlices, from.aspects);
    if (!coversMip(to, { ...destination, width, height, depth })) images.ensure(to, destination.mipLevel, slice, slices, to.aspects);
    images.mark(to, destination.mipLevel, slice, slices, to.aspects);
    from.use = to.use = queue.serial;

    const planes = planesOf(from, from.aspects);
    states.useTexture(from, STATE.COPY_SOURCE, { level: source.mipLevel, levels: 1, layer: fromSlice, layers: fromSlices, planes });
    states.useTexture(to, STATE.COPY_TARGET, { level: destination.mipLevel, levels: 1, layer: slice, layers: slices, planes });
    states.flush();
    const isWhole = !from.info.hasColor || from.sampleCount > 1 ? 1 : 0, isBox = from.is3D && to.is3D;
    for (const plane of planes) {
      for (let i = 0; i < (isBox ? 1 : depth); i++) {
        queue.stream.record(OP.COPY_TEXTURE, to.handle, subresource(to, destination.mipLevel, to.is3D ? 0 : destination.z + i, plane),
          from.handle, subresource(from, source.mipLevel, from.is3D ? 0 : source.z + i, plane),
          destination.x, destination.y, to.is3D ? destination.z + i : 0, isWhole,
          source.x, source.y, from.is3D ? source.z + i : 0, width, height, isBox ? depth : 1);
      }
    }
  }

  /** `destination` is a texture region. The bytes are copied before this returns. */
  write(destination, bytes, { offset, bytesPerRow, rowsPerImage }) {
    const { texture, aspect, width, height, depth } = destination, { info } = texture;
    const rows = Math.ceil(height / info.blockHeight), row = Math.ceil(width / info.blockWidth) * copyBlockBytes(info, aspect);
    const pitch = alignPitch(row), image = alignPlacement(pitch * rows), size = image * (depth - 1) + pitch * (rows - 1) + row;
    let source;
    if (bytesPerRow === pitch && (depth === 1 || bytesPerRow * rowsPerImage === image)) source = bytes.subarray(offset, offset + size);
    else {
      source = this.repacking(size);
      for (let z = 0; z < depth; z++) {
        for (let y = 0; y < rows; y++) {
          const at = offset + (z * rowsPerImage + y) * bytesPerRow;
          source.set(bytes.subarray(at, at + row), z * image + y * pitch);
        }
      }
    }
    const staged = this.queue.stage(source, PLACEMENT);
    this.bufferTexture(true, { ...destination, bytesPerRow: pitch, rowsPerImage: image / pitch }, { handle: staged.handle, isFixed: true }, staged.offset);
  }

  repacking(size) {
    if (size > PADDING_KEPT) return new Uint8Array(size);
    if (this.repacked.length < size) this.repacked = new Uint8Array(size);
    return this.repacked.subarray(0, size);
  }
}

export { D3D12Copies, PLACEMENT, copyBlockBytes };
