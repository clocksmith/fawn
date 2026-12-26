// Copies between buffers and textures.
//
// Vulkan wants logical sizes at the edge of a small compressed mip, where WebGPU gives whole blocks.
import { ACCESS, STAGE } from './vulkan-constants.js';
import { copyBlockBytes } from './texture-formats.js';
import { selectAspects } from './vulkan-names.js';
import { mipSize } from './vulkan-images.js';
import { OP } from './vulkan-stream.js';

/** True when a region covers its whole mip level (of each layer it names). */
function coversMip(texture, { mipLevel, x, y, z, width, height, depth }) {
  return (
    x === 0 &&
    y === 0 &&
    width >= mipSize(texture.width, mipLevel) &&
    height >= mipSize(texture.height, mipLevel) &&
    (!texture.is3D || (z === 0 && depth === mipSize(texture.depth, mipLevel)))
  );
}

class VulkanCopies {
  constructor(driver) {
    this.driver = driver;
    this.queue = driver.queue;
    this.images = driver.images;
  }

  /** Settle the contents of a copied region: read ones must exist, and partly written ones start at zero. */
  settle(texture, region, aspects, isWritten) {
    const { mipLevel, z, depth } = region;
    const layer = texture.is3D ? 0 : z, layers = texture.is3D ? 1 : depth;
    if (isWritten && coversMip(texture, region)) this.images.prepare(texture);
    else this.images.ensure(texture, mipLevel, layer, layers, aspects);
    if (isWritten) this.images.mark(texture, mipLevel, layer, layers, aspects);
  }

  /** `region` is a buffer copy of DRIVER.md. `buffer` is its buffer, or staging memory. */
  bufferTexture(isUpload, region, buffer, offset, bytesPerRow, rowsPerImage) {
    const { texture, mipLevel, aspect, x, y, z, depth } = region;
    const { info, is3D } = texture;
    const { stream, tracker, serial } = this.queue;
    const aspects = selectAspects(info, aspect);
    this.settle(texture, region, aspects, isUpload);
    if (isUpload) tracker.copy(buffer, texture);
    else tracker.copy(texture, buffer);
    texture.use = serial;
    stream.copyBufferImage(
      isUpload ? OP.BUFFER_TO_IMAGE : OP.IMAGE_TO_BUFFER,
      buffer.slot,
      offset,
      (bytesPerRow / copyBlockBytes(info, aspect)) * info.blockWidth,
      rowsPerImage * info.blockHeight,
      texture.slot,
      aspects,
      mipLevel,
      is3D ? 0 : z,
      is3D ? 1 : depth,
      x,
      y,
      is3D ? z : 0,
      Math.min(region.width, mipSize(texture.width, mipLevel) - x),
      Math.min(region.height, mipSize(texture.height, mipLevel) - y),
      is3D ? depth : 1
    );
  }

  textureTexture({ source, destination, width, height, depth }) {
    const from = source.texture, to = destination.texture;
    const clamped = ({ x, y, mipLevel }, texture) => [
      Math.min(width, mipSize(texture.width, mipLevel) - x),
      Math.min(height, mipSize(texture.height, mipLevel) - y),
    ];
    const [w, h] = clamped(source, from), [otherWidth, otherHeight] = clamped(destination, to);
    if (w !== otherWidth || h !== otherHeight) {
      this.throughBuffer(source, destination, width, height, depth);
      return;
    }
    this.settle(from, { ...source, width, height, depth }, from.aspects, false);
    this.settle(to, { ...destination, width, height, depth }, to.aspects, true);
    const { stream, tracker, serial } = this.queue;
    if (from === to) tracker.use(to, STAGE.TRANSFER, ACCESS.TRANSFER_WRITE); // two parts of one texture
    else tracker.copy(from, to);
    from.use = to.use = serial;
    stream.reserve(20);
    stream.op(OP.COPY_IMAGE);
    for (const [texture, { mipLevel, x, y, z }] of [[from, source], [to, destination]]) {
      const { is3D } = texture;
      stream.imageRegion(texture.slot, texture.aspects, mipLevel, is3D ? 0 : z, is3D ? 1 : depth, x, y, is3D ? z : 0);
    }
    stream.extent(w, h, from.is3D || to.is3D ? depth : 1);
  }

  /** Compressed edge blocks can have different logical sizes on each side. No single Vulkan size describes both. */
  throughBuffer(source, destination, width, height, depth) {
    const { info } = source.texture, region = { width, height, depth };
    const bytesPerRow = Math.ceil(width / info.blockWidth) * info.bytes;
    const rowsPerImage = Math.ceil(height / info.blockHeight);
    const chunk = this.queue.staging.reserve(bytesPerRow * rowsPerImage * depth), { offset } = chunk;
    this.bufferTexture(false, { ...source, ...region }, chunk, offset, bytesPerRow, rowsPerImage);
    this.bufferTexture(true, { ...destination, ...region }, chunk, offset, bytesPerRow, rowsPerImage);
  }

  /** `destination` is a texture region. The bytes are copied before this returns. */
  write(destination, bytes, { offset, bytesPerRow, rowsPerImage }) {
    const { texture: { info }, aspect, width, height, depth } = destination, { native, staging } = this.queue;
    const blockBytes = copyBlockBytes(info, aspect), rows = Math.ceil(height / info.blockHeight);
    const row = Math.ceil(width / info.blockWidth) * blockBytes, image = bytesPerRow * rowsPerImage;
    // Padding is worth copying only while there is little of it. A pitch that splits a texel cannot be kept.
    if (bytesPerRow % blockBytes === 0 && bytesPerRow <= 2 * row && rowsPerImage <= 2 * rows) {
      const length = image * (depth - 1) + bytesPerRow * (rows - 1) + row;
      const chunk = staging.stage(bytes.subarray(offset, offset + length));
      this.bufferTexture(true, destination, chunk, chunk.offset, bytesPerRow, rowsPerImage);
      return;
    }
    const chunk = staging.reserve(row * rows * depth);
    for (let z = 0, to = chunk.base + chunk.offset; z < depth; z++) {
      for (let y = 0, at = offset + z * image; y < rows; y++, at += bytesPerRow, to += row) {
        native.write(chunk.memory, to, bytes.subarray(at, at + row), row);
      }
    }
    this.bufferTexture(true, destination, chunk, chunk.offset, row, rows);
  }
}

export { VulkanCopies };
