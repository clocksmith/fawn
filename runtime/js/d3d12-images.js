// Textures, views, samplers, and the zero contents WebGPU promises.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { ADDRESS_MODE, CLEAR, COLOR_FORMAT, COMPARE, DEPTH_DIMENSION, DEPTH_FORMAT, FILTER, FORMAT, READ_DIMENSION, RESOURCE_DIMENSION,
  TARGET_DIMENSION, WRITE_DIMENSION, componentMapping, copyFormat } from './d3d12-formats.js';
import { RESOURCE_FLAG } from './d3d12-queue.js';
import { STATE } from './d3d12-states.js';
import { OP } from './d3d12-stream.js';
import { ASPECT, TextureContents, emptyContents, mipSize } from './native-contents.js';
import { TEXTURE_FORMATS } from './texture-formats.js';

const TEXTURE_USAGE = Object.freeze({ TEXTURE_BINDING: 0x4, STORAGE_BINDING: 0x8, RENDER_ATTACHMENT: 0x10 });
const PLANE = Object.freeze({ MAIN: 0, STENCIL: 1 });
const PITCH_ALIGNMENT = 256;
const ZERO_BYTES = 4 << 20;
const NO_COMPARISON = 0; // D3D12_COMPARISON_FUNC_NONE, which older Windows headers lack
const MAX_ANISOTROPY = 16;
const ZERO_COLOR = Object.freeze([0, 0, 0, 0]);
const floatValue = new Float32Array(1), floatBits = new Uint32Array(floatValue.buffer);

const alignPitch = (bytes) => Math.ceil(bytes / PITCH_ALIGNMENT) * PITCH_ALIGNMENT;
function bitsOf(value) {
  floatValue[0] = value;
  return floatBits[0];
}

/** Which D3D12 planes hold the given aspects. */
function planesOf(texture, aspects) {
  if (texture.info.hasStencil && !texture.info.hasDepth) return [PLANE.STENCIL]; // D3D12 has no format with stencil alone
  if (!texture.isCombined) return [PLANE.MAIN];
  return [...(aspects & ASPECT.MAIN ? [PLANE.MAIN] : []), ...(aspects & ASPECT.STENCIL ? [PLANE.STENCIL] : [])];
}

const subresource = (texture, level, slice, plane = 0) => level + texture.mipLevelCount * (slice + texture.slices * plane);

class D3D12Images extends TextureContents {
  constructor(queue, states) {
    super();
    this.queue = queue;
    this.states = states;
    this.zeros = null; // a buffer nothing ever writes
  }

  createTexture({ dimension, format, width, height, depthOrArrayLayers, mipLevelCount, sampleCount, usage, viewFormats }) {
    const info = TEXTURE_FORMATS[format], is3D = dimension === '3d', slices = is3D ? 1 : depthOrArrayLayers;
    const isAttachment = (usage & TEXTURE_USAGE.RENDER_ATTACHMENT) !== 0, isRead = (usage & TEXTURE_USAGE.TEXTURE_BINDING) !== 0;
    let nativeFormat, flags = usage & TEXTURE_USAGE.STORAGE_BINDING ? RESOURCE_FLAG.UNORDERED_ACCESS : RESOURCE_FLAG.NONE;
    if (info.hasColor) {
      if (!(format in COLOR_FORMAT)) throw new DriverError(DRIVER_ERROR.UNSUPPORTED, `D3D12 has no ${format} textures`);
      const [typeless, typed] = COLOR_FORMAT[format];
      nativeFormat = viewFormats.some((name) => name !== format) ? typeless : typed;
      if (isAttachment) flags |= RESOURCE_FLAG.RENDER_TARGET;
    } else {
      nativeFormat = isRead ? DEPTH_FORMAT[format].typeless : DEPTH_FORMAT[format].target;
      flags |= RESOURCE_FLAG.DEPTH_STENCIL; // also without the usage, because clears need it
    }
    const { native, device } = this.queue;
    const handle = native.texture(device, Uint32Array.of(RESOURCE_DIMENSION[dimension], nativeFormat, width, height,
      depthOrArrayLayers, mipLevelCount, sampleCount, flags, STATE.COMMON));
    if (!handle) throw new DriverError(DRIVER_ERROR.OUT_OF_MEMORY, native.error());
    const isCombined = info.hasDepth && info.hasStencil, planes = info.hasStencil ? [PLANE.MAIN, PLANE.STENCIL] : [PLANE.MAIN];
    return { handle, format, info, flags, is3D, isCombined, width, height, depth: is3D ? depthOrArrayLayers : 1, slices, mipLevelCount,
      sampleCount, planes, use: 0, ...emptyContents(isCombined, mipLevelCount, slices),
      ...this.states.newTexture(mipLevelCount * slices * planes.length) };
  }

  destroyTexture(texture) { this.queue.retire(texture.handle); }

  createView(texture, { format, dimension, aspect, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount, swizzle }) {
    const { info, handle, is3D } = texture, isStencil = info.hasStencil && (aspect === 'stencil-only' || !info.hasDepth);
    const layer = is3D ? 0 : baseArrayLayer, layers = is3D ? 1 : arrayLayerCount;
    const aspects = aspect === 'all' || !texture.isCombined ? texture.aspects : isStencil ? ASPECT.STENCIL : ASPECT.MAIN;
    const read = info.hasColor ? COLOR_FORMAT[format][1] : DEPTH_FORMAT[texture.format][isStencil ? 'stencil' : 'depth'];
    const readDimension = READ_DIMENSION[texture.sampleCount > 1 ? '2d-multisampled' : dimension];
    return { texture, aspects, planes: planesOf(texture, aspects), baseMipLevel, mipLevelCount, baseArrayLayer: layer, arrayLayerCount: layers,
      targetFormat: info.hasColor ? read : DEPTH_FORMAT[texture.format].target,
      range: { level: baseMipLevel, levels: mipLevelCount, layer, layers, planes: planesOf(texture, aspects) },
      readWords: [handle, read, readDimension, baseMipLevel, mipLevelCount, layer, layers, isStencil ? PLANE.STENCIL : PLANE.MAIN,
        componentMapping(swizzle, isStencil)],
      writeWords: [handle, read, WRITE_DIMENSION[dimension] ?? 0, baseMipLevel, layer, layers] };
  }

  releaseView() {} // descriptors belong to bind groups

  createSampler({ addressModeU, addressModeV, addressModeW, magFilter, minFilter, mipmapFilter, lodMinClamp, lodMaxClamp, compare,
    maxAnisotropy }) {
    const filter = maxAnisotropy > 1 ? FILTER.ANISOTROPIC : (minFilter === 'linear' ? FILTER.MIN_LINEAR : 0) |
      (magFilter === 'linear' ? FILTER.MAG_LINEAR : 0) | (mipmapFilter === 'linear' ? FILTER.MIP_LINEAR : 0);
    return { words: [filter | (compare ? FILTER.COMPARISON : 0), ADDRESS_MODE[addressModeU], ADDRESS_MODE[addressModeV],
      ADDRESS_MODE[addressModeW], Math.min(maxAnisotropy, MAX_ANISOTROPY), compare ? COMPARE[compare] : NO_COMPARISON, bitsOf(lodMinClamp), bitsOf(lodMaxClamp)] };
  }

  // === Attachments ===

  /** Describe a color target in `slot`. A slice of a 3D texture is a depth slice. */
  colorView(slot, texture, format, level, slice, count = 1) {
    const dimension = texture.sampleCount > 1 ? TARGET_DIMENSION.multisampled : texture.is3D ? TARGET_DIMENSION.volume : TARGET_DIMENSION.array;
    this.queue.stream.record(OP.COLOR_VIEW, slot, texture.handle, format, dimension, level, slice, count);
  }

  /** A slot without an attachment. D3D12 wants some format even then. */
  emptyColorView(slot) { this.queue.stream.record(OP.COLOR_VIEW, slot, 0, FORMAT.RGBA8_UNORM, TARGET_DIMENSION.array, 0, 0, 1); }

  depthView(texture, level, slice, readOnlyFlags = 0) {
    const dimension = texture.sampleCount > 1 ? DEPTH_DIMENSION.multisampled : DEPTH_DIMENSION.array;
    this.queue.stream.record(OP.DEPTH_VIEW, texture.handle, DEPTH_FORMAT[texture.format].target, dimension, level, slice, 1, readOnlyFlags);
  }

  // === Zeros ===

  /** `ZERO_BYTES` of zeros to copy from. */
  zeroMemory() { return this.zeros ??= { handle: this.queue.buffer(ZERO_BYTES), ...this.states.newBuffer(false) }; }

  /** Zero the given aspects of one slice of one mip. */
  zero(texture, level, slice, aspects) {
    const { queue, states } = this, { info, flags } = texture;
    texture.use = queue.serial;
    if (!info.hasColor) {
      states.useTexture(texture, STATE.DEPTH_WRITE, { level, levels: 1, layer: slice, layers: 1 });
      states.flush();
      this.depthView(texture, level, slice);
      const isStencil = texture.isCombined ? aspects & ASPECT.STENCIL : info.hasStencil;
      queue.stream.clearDepth((info.hasDepth && aspects & ASPECT.MAIN ? CLEAR.DEPTH : 0) | (isStencil ? CLEAR.STENCIL : 0), 0, 0);
    } else if (flags & RESOURCE_FLAG.RENDER_TARGET) this.zeroPlanes(texture, level, slice, 0, mipSize(texture.depth, level));
    else this.zeroBlocks(texture, level, slice);
  }

  /** `first` and `count` are depth slices of a 3D texture. */
  zeroPlanes(texture, level, slice, first, count) {
    texture.use = this.queue.serial;
    this.states.useTexture(texture, STATE.RENDER_TARGET, { level, levels: 1, layer: slice, layers: 1 });
    this.states.flush();
    if (texture.is3D) this.colorView(0, texture, COLOR_FORMAT[texture.format][1], level, first, count);
    else this.colorView(0, texture, COLOR_FORMAT[texture.format][1], level, slice);
    this.queue.stream.clearColor(0, ZERO_COLOR);
  }

  /** Textures that cannot be a target are zeroed by copies. */
  zeroBlocks(texture, level, slice) {
    const { info } = texture, { queue, states } = this;
    const zeros = this.zeroMemory();
    states.useBuffer(zeros, STATE.COPY_SOURCE);
    states.useTexture(texture, STATE.COPY_TARGET, { level, levels: 1, layer: slice, layers: 1 });
    states.flush();
    this.repeatRows(texture, level, slice, 0, mipSize(texture.depth, level), zeros.handle, 0, ZERO_BYTES, copyFormat(info, 'all'));
  }

  /** Fill whole depth slices from `bytes` of memory in which every row is the same. States are already set. */
  repeatRows(texture, level, slice, firstPlane, planes, buffer, offset, bytes, format) {
    const { blockWidth, blockHeight } = texture.info, { stream } = this.queue;
    const columns = Math.ceil(mipSize(texture.width, level) / blockWidth), rows = Math.ceil(mipSize(texture.height, level) / blockHeight);
    const pitch = alignPitch(columns * texture.info.bytes), rowsPerCall = Math.min(rows, Math.floor(bytes / pitch));
    const target = subresource(texture, level, slice), width = columns * blockWidth;
    for (let z = firstPlane; z < firstPlane + planes; z++) {
      for (let y = 0; y < rows; y += rowsPerCall) {
        const height = Math.min(rows - y, rowsPerCall) * blockHeight;
        stream.record(OP.BUFFER_TO_TEXTURE, texture.handle, target, buffer, offset, 0, format, width, height, pitch, 0, y * blockHeight, z, 0,
          0, 0, 0, width, height, 1);
      }
    }
  }
}

export { D3D12Images, PITCH_ALIGNMENT, ZERO_BYTES, alignPitch, planesOf, subresource };
