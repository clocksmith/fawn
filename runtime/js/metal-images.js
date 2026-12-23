// Textures, views, samplers, and the zero contents WebGPU promises.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { ADDRESS_MODE, COMPARE, FILTER, LOAD_ACTION, MIP_FILTER, PIXEL_FORMAT, STENCIL_VIEW_FORMAT, STORE_ACTION, SWIZZLE,
  TEXTURE_FORMATS, TEXTURE_TYPE, copyBlockBytes } from './metal-formats.js';
import { OP } from './metal-stream.js';

const TEXTURE_USAGE = Object.freeze({ TEXTURE_BINDING: 0x4, STORAGE_BINDING: 0x8, RENDER_ATTACHMENT: 0x10 });
const METAL_USAGE = Object.freeze({ SHADER_READ: 1, SHADER_WRITE: 2, RENDER_TARGET: 4, PIXEL_FORMAT_VIEW: 16 });
const PRIVATE_STORAGE = 2;
const ASPECT = Object.freeze({ MAIN: 1, STENCIL: 2 }); // MAIN is color or depth
const BLIT_OPTION = Object.freeze({ NONE: 0, DEPTH: 1, STENCIL: 2 });
const IDENTITY_SWIZZLE = 'rgba';
const ZERO_BYTES = 4 << 20;
const MAX_ANISOTROPY = 16;

const mipSize = (size, level) => Math.max(1, size >> level);

class MetalImages {
  constructor(native, device, queue) {
    this.native = native;
    this.device = device;
    this.queue = queue;
    this.zeros = 0; // a buffer nothing ever writes
    this.journal = null; // initialization marks of the submission being recorded, for rollback
  }

  made(handle, code = DRIVER_ERROR.INTERNAL) {
    if (!handle) throw new DriverError(code, this.native.error());
    return handle;
  }

  createTexture({ dimension, format, width, height, depthOrArrayLayers, mipLevelCount, sampleCount, usage }) {
    const info = TEXTURE_FORMATS[format], is3D = dimension === '3d';
    const isCombined = info.hasDepth && info.hasStencil;
    const slices = is3D ? 1 : depthOrArrayLayers;
    const type = TEXTURE_TYPE[sampleCount > 1 ? '2d-multisampled' : dimension === '2d' && slices > 1 ? '2d-array' : dimension];
    const metalUsage = (usage & TEXTURE_USAGE.TEXTURE_BINDING ? METAL_USAGE.SHADER_READ : 0) |
      (usage & TEXTURE_USAGE.STORAGE_BINDING ? METAL_USAGE.SHADER_READ | METAL_USAGE.SHADER_WRITE : 0) |
      (usage & TEXTURE_USAGE.RENDER_ATTACHMENT ? METAL_USAGE.RENDER_TARGET : 0) |
      (isCombined ? METAL_USAGE.PIXEL_FORMAT_VIEW : 0);
    const metalFormat = PIXEL_FORMAT[format];
    const handle = this.made(this.native.texture(this.device, Uint32Array.of(type, metalFormat, width, height,
      is3D ? depthOrArrayLayers : 1, mipLevelCount, sampleCount, slices, metalUsage, PRIVATE_STORAGE)), DRIVER_ERROR.OUT_OF_MEMORY);
    return { handle, format, metalFormat, info, type, is3D, isCombined, width, height, depth: is3D ? depthOrArrayLayers : 1, slices,
      mipLevelCount, sampleCount, aspects: isCombined ? ASPECT.MAIN | ASPECT.STENCIL : ASPECT.MAIN, use: 0, aliases: null,
      contents: new Uint8Array(mipLevelCount * slices), missing: mipLevelCount * slices };
  }

  destroyTexture(texture) {
    this.queue.retire(texture.handle);
    if (texture.aliases) for (const handle of texture.aliases.values()) this.queue.retire(handle);
  }

  createView(texture, { format, dimension, aspect, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount, swizzle }) {
    const isStencil = aspect === 'stencil-only' && texture.isCombined;
    // Metal reads depth through the texture's own format. Only stencil needs a different one.
    const metalFormat = isStencil ? STENCIL_VIEW_FORMAT : texture.info.hasColor ? PIXEL_FORMAT[format] : texture.metalFormat;
    const type = TEXTURE_TYPE[texture.sampleCount > 1 ? '2d-multisampled' : dimension];
    const view = { texture, baseMipLevel, mipLevelCount, baseArrayLayer: texture.is3D ? 0 : baseArrayLayer,
      arrayLayerCount: texture.is3D ? 1 : arrayLayerCount, isOwned: true, handle: 0,
      aspects: aspect === 'all' || !texture.isCombined ? texture.aspects : isStencil ? ASPECT.STENCIL : ASPECT.MAIN };
    const isWhole = metalFormat === texture.metalFormat && type === texture.type && swizzle === IDENTITY_SWIZZLE &&
      mipLevelCount === texture.mipLevelCount && view.arrayLayerCount === texture.slices;
    if (isWhole) {
      view.handle = texture.handle;
      view.isOwned = false;
      return view;
    }
    view.handle = this.made(this.native.texture_view(texture.handle, Uint32Array.of(metalFormat, type, baseMipLevel, mipLevelCount,
      view.baseArrayLayer, view.arrayLayerCount, ...[...swizzle].map((channel) => SWIZZLE[channel]))));
    return view;
  }

  releaseView(view) { if (view.isOwned) this.queue.retire(view.handle); }

  /** The whole texture under another format of the same block layout, such as the sRGB twin. */
  alias(texture, metalFormat) {
    texture.aliases ??= new Map();
    let handle = texture.aliases.get(metalFormat);
    if (!handle) {
      handle = this.made(this.native.texture_view(texture.handle, Uint32Array.of(metalFormat, texture.type, 0,
        texture.mipLevelCount, 0, texture.slices, ...[...IDENTITY_SWIZZLE].map((channel) => SWIZZLE[channel]))));
      texture.aliases.set(metalFormat, handle);
    }
    return handle;
  }

  createSampler({ addressModeU, addressModeV, addressModeW, magFilter, minFilter, mipmapFilter, lodMinClamp, lodMaxClamp, compare,
    maxAnisotropy }) {
    return { handle: this.made(this.native.sampler(this.device,
      Uint32Array.of(ADDRESS_MODE[addressModeU], ADDRESS_MODE[addressModeV], ADDRESS_MODE[addressModeW], FILTER[magFilter],
        FILTER[minFilter], MIP_FILTER[mipmapFilter], COMPARE[compare ?? 'never'], Math.min(maxAnisotropy, MAX_ANISOTROPY)),
      Float32Array.of(lodMinClamp, lodMaxClamp))) };
  }

  // === Contents ===

  /** Zero whatever a use is about to read, or leave partly unwritten. */
  ensure(texture, level, slice, count, aspects) {
    if (!texture.missing) return;
    for (let i = slice; i < slice + count; i++) {
      const lacking = aspects & ~texture.contents[level * texture.slices + i];
      if (!lacking) continue;
      if (texture.sampleCount > 1) this.zeroSamples(texture, lacking);
      else {
        if (lacking & ASPECT.MAIN) this.zero(texture, level, i, 'depth-only');
        if (lacking & ASPECT.STENCIL) this.zero(texture, level, i, 'stencil-only');
      }
      this.mark(texture, level, i, 1, lacking);
    }
  }

  ensureView({ texture, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount, aspects }) {
    for (let level = baseMipLevel; level < baseMipLevel + mipLevelCount && texture.missing; level++) {
      this.ensure(texture, level, baseArrayLayer, arrayLayerCount, aspects);
    }
  }

  /** Record that these aspects now have contents. */
  mark(texture, level, slice, count, aspects) {
    for (let i = slice; texture.missing && i < slice + count; i++) {
      const at = level * texture.slices + i, before = texture.contents[at];
      if ((before & aspects) === aspects) continue;
      this.journal?.push(texture, at, before);
      texture.contents[at] = before | aspects;
      if (texture.contents[at] === texture.aspects) texture.missing--;
    }
  }

  /** A pass discarded these aspects, so they read as zero from now on. */
  unmark(texture, level, slice, aspects) {
    const at = level * texture.slices + slice, before = texture.contents[at];
    if (!(before & aspects)) return;
    this.journal?.push(texture, at, before);
    if (before === texture.aspects) texture.missing++;
    texture.contents[at] = before & ~aspects;
  }

  beginRecording() { this.journal = []; }
  endRecording() { this.journal = null; }

  /** A submission failed, so the clears and writes it recorded never ran. */
  rollBack() {
    const { journal } = this;
    this.journal = null;
    for (let i = journal.length - 3; i >= 0; i -= 3) {
      const texture = journal[i], at = journal[i + 1], before = journal[i + 2];
      texture.missing += (texture.contents[at] === texture.aspects) - (before === texture.aspects);
      texture.contents[at] = before;
    }
  }

  /** Only a render pass can write every sample. */
  zeroSamples(texture, aspects) {
    const { hasColor, hasDepth, hasStencil } = texture.info, { handle } = texture;
    const action = (aspect) => (aspects & aspect ? LOAD_ACTION.clear : LOAD_ACTION.load);
    texture.use = this.queue.serial;
    this.queue.stream.beginRender({
      colors: hasColor ? [{ texture: handle, load: LOAD_ACTION.clear, store: STORE_ACTION.store }] : [],
      depth: hasDepth ? { texture: handle, load: action(ASPECT.MAIN), store: STORE_ACTION.store } : null,
      stencil: hasStencil ? { texture: handle, load: action(texture.isCombined ? ASPECT.STENCIL : ASPECT.MAIN), store: STORE_ACTION.store } : null,
    });
    this.queue.stream.end();
  }

  zero(texture, level, slice, aspect, firstPlane = 0, planes = mipSize(texture.depth, level)) {
    const { info } = texture;
    const width = mipSize(texture.width, level), height = mipSize(texture.height, level);
    const row = Math.ceil(width / info.blockWidth) * copyBlockBytes(info, aspect);
    const rows = Math.ceil(height / info.blockHeight), rowsPerCall = Math.min(rows, Math.floor(ZERO_BYTES / row));
    this.zeros ||= this.queue.buffer(ZERO_BYTES);
    texture.use = this.queue.serial;
    for (let z = firstPlane; z < firstPlane + planes; z++) {
      for (let first = 0; first < rows; first += rowsPerCall) {
        const y = first * info.blockHeight;
        this.queue.stream.bufferTexture(OP.BUFFER_TO_TEXTURE, this.zeros, 0, row, row * rowsPerCall, texture.handle, slice, level,
          0, y, z, width, Math.min(height - y, rowsPerCall * info.blockHeight), 1, blitOption(texture, aspect));
      }
    }
  }
}

function blitOption(texture, aspect) {
  if (!texture.isCombined) return BLIT_OPTION.NONE;
  return aspect === 'stencil-only' ? BLIT_OPTION.STENCIL : BLIT_OPTION.DEPTH;
}

function aspectBits(texture, aspect) {
  if (aspect === 'all' || !texture.isCombined) return texture.aspects;
  return aspect === 'stencil-only' ? ASPECT.STENCIL : ASPECT.MAIN;
}

export { ASPECT, MetalImages, TEXTURE_USAGE, aspectBits, blitOption, mipSize };
