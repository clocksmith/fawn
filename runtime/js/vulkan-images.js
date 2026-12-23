// Textures, views, samplers, and the zero contents WebGPU promises.
//
// An image goes from UNDEFINED to GENERAL before its first use and stays there. Each mip level of each layer remembers
// which aspects have contents. What a command is about to read, or to leave partly unwritten, is cleared right before.
import { GPUTextureUsage } from './gpu-constants.js';
import { ACCESS, KIND, STAGE } from './vulkan-constants.js';
import { ADDRESS_MODE, ASPECT, COMPARE, FILTER, FORMATS, IMAGE_TYPE, SWIZZLE, VIEW_TYPE, aspectsOf, selectAspects } from './vulkan-names.js';
import { PLACEMENT } from './vulkan-memory.js';
import { OP } from './vulkan-stream.js';

const IMAGE_FLAG = Object.freeze({ MUTABLE_FORMAT: 0x8, CUBE_COMPATIBLE: 0x10, ARRAY_COMPATIBLE: 0x20, EXTENDED_USAGE: 0x100 });
const IMAGE_USAGE = Object.freeze({ TRANSFER_SRC: 0x1, TRANSFER_DST: 0x2, SAMPLED: 0x4, STORAGE: 0x8, COLOR: 0x10, DEPTH_STENCIL: 0x20 });
const UNDEFINED_LAYOUT = 0;
const CUBE_FACES = 6;
const IDENTITY_SWIZZLE = Object.freeze([0, 0, 0, 0]);
const JOURNAL_STEP = 3;
const floatValue = new Float32Array(1), floatBits = new Uint32Array(floatValue.buffer);

const mipSize = (size, level) => Math.max(1, size >>> level);

function bitsOf(value) {
  floatValue[0] = value;
  return floatBits[0];
}

/** Image usage without the transfers that every image allows. */
function viewUsage(usage, info) {
  let flags = 0;
  if (usage & GPUTextureUsage.TEXTURE_BINDING) flags |= IMAGE_USAGE.SAMPLED;
  if (usage & GPUTextureUsage.STORAGE_BINDING) flags |= IMAGE_USAGE.STORAGE;
  if (usage & GPUTextureUsage.RENDER_ATTACHMENT) flags |= info.hasColor ? IMAGE_USAGE.COLOR : IMAGE_USAGE.DEPTH_STENCIL;
  return flags;
}

class VulkanTexture {
  constructor(slot, slice, nativeFormat, { format, dimension, width, height, depthOrArrayLayers, mipLevelCount, sampleCount }) {
    this.slot = slot;
    this.slice = slice;
    this.nativeFormat = nativeFormat;
    this.info = FORMATS[format];
    this.is3D = dimension === '3d';
    this.width = width;
    this.height = height;
    this.depth = this.is3D ? depthOrArrayLayers : 1;
    this.layers = this.is3D ? 1 : depthOrArrayLayers;
    this.mipLevelCount = mipLevelCount;
    this.sampleCount = sampleCount;
    this.aspects = aspectsOf(this.info);
    this.needsLayout = true;
    this.needsZero = false; // buffers and textures share one check in bind groups
    this.contents = new Uint8Array(mipLevelCount * this.layers); // aspects with contents
    this.missing = this.contents.length; // entries that lack an aspect
    this.use = 0;
    this.readEpoch = 0;
    this.writeEpoch = 0;
  }
}

class VulkanImages {
  constructor(queue, adapter) {
    this.queue = queue;
    this.formats = adapter.formats;
    this.maxAnisotropy = adapter.native.anisotropy;
    this.hasAnisotropy = adapter.features.has('samplerAnisotropy');
    this.journal = null; // changes of the submission being recorded, for rollback
  }

  createTexture(descriptor) {
    const { objects, memory } = this.queue;
    const { dimension, format, width, height, depthOrArrayLayers, mipLevelCount, sampleCount, usage, viewFormats } = descriptor;
    const info = FORMATS[format], is3D = dimension === '3d', layers = is3D ? 1 : depthOrArrayLayers;
    const nativeFormat = this.formats[format];
    const views = viewFormats.length ? [...new Set([format, ...viewFormats])].map(name => this.formats[name]) : [];
    const isCube = dimension === '2d' && width === height && layers >= CUBE_FACES && sampleCount === 1;
    const flags = (views.length > 1 ? IMAGE_FLAG.MUTABLE_FORMAT | IMAGE_FLAG.EXTENDED_USAGE : 0) | (isCube ? IMAGE_FLAG.CUBE_COMPATIBLE : 0) |
      (is3D && usage & GPUTextureUsage.RENDER_ATTACHMENT ? IMAGE_FLAG.ARRAY_COMPATIBLE : 0);
    const slot = objects.create(KIND.IMAGE, Uint32Array.of(flags, IMAGE_TYPE[dimension], nativeFormat, width, height, is3D ? depthOrArrayLayers : 1,
      mipLevelCount, layers, sampleCount, IMAGE_USAGE.TRANSFER_SRC | IMAGE_USAGE.TRANSFER_DST | viewUsage(usage, info), views.length, ...views));
    try {
      return new VulkanTexture(slot, memory.allocate(slot, PLACEMENT.IMAGE), nativeFormat, descriptor);
    } catch (error) {
      objects.destroy(slot);
      objects.sweep();
      throw error;
    }
  }

  destroyTexture(texture) { this.queue.retire(texture.slot, texture.slice); }

  createView(texture, { format, dimension, aspect, usage, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount, swizzle }) {
    const { info } = texture, flags = viewUsage(usage, info), aspects = selectAspects(info, aspect);
    // Depth and stencil are read through the texture's own format. The aspect bits pick one of them.
    const nativeFormat = info.hasColor ? this.formats[format] : texture.nativeFormat;
    const firstLayer = texture.is3D ? 0 : baseArrayLayer, layers = texture.is3D ? 1 : arrayLayerCount;
    // A view that no command can use, because its texture only allows copies, has no Vulkan counterpart.
    const slot = flags === 0 ? 0 : this.nativeView(texture, VIEW_TYPE[dimension], nativeFormat, aspects, baseMipLevel, mipLevelCount,
      firstLayer, layers, swizzle === 'rgba' ? IDENTITY_SWIZZLE : [...swizzle].map(channel => SWIZZLE[channel]), flags);
    return { slot, texture, nativeFormat, aspects, baseMipLevel, mipLevelCount, baseArrayLayer: firstLayer, arrayLayerCount: layers, planes: null };
  }

  nativeView(texture, type, format, aspects, level, levels, layer, layers, swizzle, usage) {
    return this.queue.objects.create(KIND.VIEW, Uint32Array.of(texture.slot, type, format, aspects, level, levels, layer, layers, ...swizzle, usage));
  }

  /** The view an attachment uses: the view itself, or one depth slice of a 3D view. */
  attachmentSlot(view, depthSlice) {
    if (!view.texture.is3D) return view.slot;
    view.planes ??= new Map();
    let slot = view.planes.get(depthSlice);
    if (slot === undefined) {
      slot = this.nativeView(view.texture, VIEW_TYPE['2d'], view.nativeFormat, view.aspects, view.baseMipLevel, 1, depthSlice, 1, IDENTITY_SWIZZLE,
        IMAGE_USAGE.COLOR);
      view.planes.set(depthSlice, slot);
    }
    return slot;
  }

  releaseView(view) {
    if (view.slot) this.queue.retire(view.slot);
    if (view.planes) for (const slot of view.planes.values()) this.queue.retire(slot);
  }

  createSampler({ addressModeU, addressModeV, addressModeW, magFilter, minFilter, mipmapFilter, lodMinClamp, lodMaxClamp, compare, maxAnisotropy }) {
    const anisotropy = this.hasAnisotropy && maxAnisotropy > 1 ? Math.min(maxAnisotropy, this.maxAnisotropy) : 0;
    return { slot: this.queue.objects.create(KIND.SAMPLER, Uint32Array.of(FILTER[magFilter], FILTER[minFilter], FILTER[mipmapFilter],
      ADDRESS_MODE[addressModeU], ADDRESS_MODE[addressModeV], ADDRESS_MODE[addressModeW], compare ? 1 : 0, COMPARE[compare ?? 'never'],
      bitsOf(anisotropy), bitsOf(lodMinClamp), bitsOf(lodMaxClamp))) };
  }

  // === Contents ===

  /** Give the image its layout before anything uses it. */
  prepare(texture) {
    if (!texture.needsLayout) return;
    this.journal?.push(texture, -1, 0);
    texture.needsLayout = false;
    this.queue.stream.imageBarrier(texture.slot, this.allAspects(texture), UNDEFINED_LAYOUT);
  }

  // A stencil8 texture may be stored in a combined format, and a layout change must name both aspects.
  allAspects(texture) {
    const isCombined = texture.nativeFormat === this.formats['depth24plus-stencil8'] || texture.nativeFormat === this.formats['depth32float-stencil8'];
    return isCombined ? ASPECT.DEPTH | ASPECT.STENCIL : texture.aspects;
  }

  /** Clear what a command is about to read, or leave partly unwritten. */
  ensure(texture, level, layer, count, aspects) {
    this.prepare(texture);
    const { contents, layers } = texture, end = layer + count;
    for (let first = layer; texture.missing && first < end;) {
      const lacking = aspects & ~contents[level * layers + first];
      let last = first + 1;
      while (last < end && (aspects & ~contents[level * layers + last]) === lacking) last++;
      if (lacking) {
        this.clear(texture, level, first, last - first, lacking);
        this.mark(texture, level, first, last - first, lacking);
      }
      first = last;
    }
  }

  ensureView({ texture, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount, aspects }) {
    this.prepare(texture);
    for (let level = baseMipLevel; level < baseMipLevel + mipLevelCount && texture.missing; level++) {
      this.ensure(texture, level, baseArrayLayer, arrayLayerCount, aspects);
    }
  }

  clear(texture, level, layer, count, aspects) {
    const { queue } = this, { stream, tracker } = queue;
    tracker.use(texture, STAGE.TRANSFER, ACCESS.TRANSFER_WRITE);
    texture.use = queue.serial;
    if (texture.info.isCompressed) this.copyZeros(texture, level, layer, count);
    else if (texture.info.hasColor) stream.clearColor(texture.slot, level, layer, count);
    else stream.clearDepthStencil(texture.slot, level, layer, count, aspects);
  }

  copyZeros(texture, level, layer, count) {
    const { queue } = this, { info } = texture, width = mipSize(texture.width, level), height = mipSize(texture.height, level);
    const depth = mipSize(texture.depth, level);
    const size = Math.ceil(width / info.blockWidth) * Math.ceil(height / info.blockHeight) * info.bytes * depth * count;
    const chunk = queue.staging.reserve(size);
    queue.native.zero(chunk.memory, chunk.base + chunk.offset, size);
    queue.stream.copyBufferImage(OP.BUFFER_TO_IMAGE, chunk.slot, chunk.offset, 0, 0, texture.slot, ASPECT.COLOR, level, layer, count, 0, 0, 0, width, height, depth);
  }

  /** Record that these aspects now have contents. */
  mark(texture, level, layer, count, aspects) {
    for (let i = layer; texture.missing && i < layer + count; i++) {
      const at = level * texture.layers + i, before = texture.contents[at];
      if ((before & aspects) === aspects) continue;
      this.journal?.push(texture, at, before);
      texture.contents[at] = before | aspects;
      if (texture.contents[at] === texture.aspects) texture.missing--;
    }
  }

  /** A pass discarded these aspects, so they read as zero from now on. */
  unmark(texture, level, layer, aspects) {
    const at = level * texture.layers + layer, before = texture.contents[at];
    if (!(before & aspects)) return;
    this.journal?.push(texture, at, before);
    if (before === texture.aspects) texture.missing++;
    texture.contents[at] = before & ~aspects;
  }

  hasContents({ texture, baseMipLevel, baseArrayLayer }, aspects) {
    return (texture.contents[baseMipLevel * texture.layers + baseArrayLayer] & aspects) === aspects;
  }

  beginRecording() { this.journal = []; }
  endRecording() { this.journal = null; }

  /** The submission was thrown away, so the layout changes, clears and writes it recorded never ran. */
  rollBack() {
    const { journal } = this;
    this.journal = null;
    for (let i = journal.length - JOURNAL_STEP; i >= 0; i -= JOURNAL_STEP) {
      const texture = journal[i], at = journal[i + 1], before = journal[i + 2];
      if (at < 0) {
        texture.needsLayout = true;
        continue;
      }
      texture.missing += Number(texture.contents[at] === texture.aspects) - Number(before === texture.aspects);
      texture.contents[at] = before;
    }
  }
}

export { VulkanImages, mipSize };
