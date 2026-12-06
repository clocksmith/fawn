// Vulkan images, views, samplers and buffer/image copies for the JavaScript driver.
// Every image stays in the GENERAL layout after a whole-image zero initialization.
import { ADDRESS, ASPECT, COMPARE, FEATURE, FILTER, FORMAT_FEATURE, TEXTURE_FORMATS, VIEW_TYPE,
  aspectBytes, imageUsage } from './vulkan-formats.js';

const h = 'u64', p = 'ptr', u = 'u32', r = 'i32', v = 'void';
export const textureSignatures = {
  features: [[h], u], format_features: [[h, u], u],
  texture_image: [[h, p, p], r], destroy_image: [[h, h], v], image_requirements: [[h, h, p, p], v],
  bind_image: [[h, h, h], r], texture_view: [[h, h, p, p], r], destroy_view: [[h, h], v],
  texture_sampler: [[h, p, p, p], r], destroy_sampler: [[h, h], v],
  subresource_barrier: [[h, h, p], v], clear_image: [[h, h, p], v], copy_buffer_image: [[h, h, h, u, p], v],
};

const COPY_SRC = 1, COPY_DST = 2, TEXTURE_BINDING = 4, STORAGE_BINDING = 8, RENDER_ATTACHMENT = 16;
const TOP_STAGE = 0x1, TRANSFER_STAGE = 0x1000, TRANSFER_WRITE = 0x1000, GENERAL = 1;
const MAX_2D = 8192, MAX_3D = 2048, MAX_LAYERS = 256;
const VIEW_DIMENSIONS = { '1d': ['1d'], '2d': ['2d', '2d-array', 'cube', 'cube-array'], '3d': ['3d'] };

export function invalid(path, message) {
  const error = new Error(`${path}: ${message}`);
  error.code = 'DOE_JS_VALIDATION';
  throw error;
}
const integer = (value, low, high) => Number.isSafeInteger(value) && value >= low && value <= high;

export function makeVulkanTextures({ vk, ptr, device, gpu, memoryFlags, make, check, barrier, features, graphics }) {
  const formatFeatures = new Map();
  function supports(vkFormat, needs) {
    if (!formatFeatures.has(vkFormat)) formatFeatures.set(vkFormat, vk.format_features(gpu, vkFormat));
    return (formatFeatures.get(vkFormat) & needs) === needs;
  }
  // Resolve a WebGPU format to the first Vulkan format with the features its usage needs.
  function resolveFormat(name, needs = 0) {
    const info = Object.hasOwn(TEXTURE_FORMATS, name) ? TEXTURE_FORMATS[name] : undefined;
    if (!info) invalid('texture.format', `unsupported format ${String(name)}`);
    const candidates = Array.isArray(info.vk) ? info.vk : [info.vk];
    const vkFormat = candidates.find(candidate => supports(candidate, needs));
    if (vkFormat === undefined) invalid('texture.format', `${name} lacks the adapter features its usage requires`);
    return { name, info, vkFormat };
  }
  function attachable(name) {
    const info = TEXTURE_FORMATS[name];
    return resolveFormat(name, info?.aspects === ASPECT.COLOR ? FORMAT_FEATURE.color : FORMAT_FEATURE.depthStencil);
  }

  function releaseTexture(texture) {
    for (const view of texture.views) vk.destroy_view(device, view.handle);
    texture.views.length = 0;
    if (texture.image) vk.destroy_image(device, texture.image);
    if (texture.memory) {
      if (vk.free_image_memory) vk.free_image_memory(device, texture.memory);
      else vk.free(device, texture.memory);
    }
  }

  // createTexture(descriptor) or the legacy createTexture(width, height, usage) for 2D rgba8unorm.
  function createTexture(descriptor, legacyHeight, legacyUsage) {
    const desc = typeof descriptor === 'number'
      ? { width: descriptor, height: legacyHeight, usage: legacyUsage } : descriptor;
    const { format = 'rgba8unorm', width, height = 1, depthOrArrayLayers = 1, mipLevelCount = 1,
      sampleCount = 1, usage, dimension = '2d' } = desc;
    if (!['1d', '2d', '3d'].includes(dimension)) invalid('texture.dimension', 'expected 1d, 2d or 3d');
    const max = dimension === '3d' ? MAX_3D : MAX_2D;
    if (!integer(width, 1, max) || !integer(height, 1, dimension === '1d' ? 1 : max) ||
        !integer(depthOrArrayLayers, 1, dimension === '3d' ? MAX_3D : dimension === '1d' ? 1 : MAX_LAYERS)) {
      invalid('texture.size', 'outside supported extents');
    }
    if (!integer(usage, 1, 0x1f)) invalid('texture.usage', 'unsupported usage');
    if (usage & RENDER_ATTACHMENT && !graphics) invalid('texture.usage', 'render attachments need a graphics queue');
    const largest = Math.max(width, height, dimension === '3d' ? depthOrArrayLayers : 1);
    if (!integer(mipLevelCount, 1, Math.floor(Math.log2(largest)) + 1)) {
      invalid('texture.mipLevelCount', 'too many levels');
    }
    if (sampleCount !== 1 && sampleCount !== 4) invalid('texture.sampleCount', 'expected 1 or 4');
    if (sampleCount === 4 && (dimension !== '2d' || mipLevelCount !== 1 || depthOrArrayLayers !== 1 ||
        !(usage & RENDER_ATTACHMENT) || usage & STORAGE_BINDING)) {
      invalid('texture.sampleCount', 'multisampled textures are single-level 2D render attachments');
    }
    const aspects = TEXTURE_FORMATS[format]?.aspects;
    let needs = 0;
    if (usage & TEXTURE_BINDING) needs |= FORMAT_FEATURE.sampled;
    if (usage & STORAGE_BINDING) needs |= FORMAT_FEATURE.storage;
    if (usage & RENDER_ATTACHMENT) {
      needs |= aspects === ASPECT.COLOR ? FORMAT_FEATURE.color : FORMAT_FEATURE.depthStencil;
    }
    const { info, vkFormat } = resolveFormat(format, needs);
    if (info.aspects !== ASPECT.COLOR && (dimension !== '2d' || usage & STORAGE_BINDING)) {
      invalid('texture.format', 'depth and stencil textures are 2D and not storage-bindable');
    }
    const type = { '1d': 0, '2d': 1, '3d': 2 }[dimension];
    const cube = dimension === '2d' && width === height && depthOrArrayLayers >= 6 ? 0x10 : 0;
    const words = Uint32Array.of(type, vkFormat, width, height, depthOrArrayLayers, mipLevelCount, sampleCount,
      imageUsage(usage, info.aspects), cube);
    const texture = { image: make('texture_image', device, ptr(words)), format, vkFormat, info, width, height,
      depthOrArrayLayers, layers: dimension === '3d' ? 1 : depthOrArrayLayers, mipLevelCount, sampleCount, usage,
      dimension, views: [], initialized: false };
    try {
      const size = new BigUint64Array(1), bits = new Uint32Array(1);
      vk.image_requirements(device, texture.image, ptr(size), ptr(bits));
      const allowed = index => (bits[0] & (1 << index)) !== 0;
      let kind = memoryFlags.findIndex((flags, i) => allowed(i) && flags & 1);
      if (kind < 0) kind = memoryFlags.findIndex((_, i) => allowed(i));
      if (kind < 0) throw new Error('No compatible Vulkan image memory type');
      texture.memory = vk.image_allocate
        ? make('image_allocate', device, texture.image, size[0], kind)
        : make('allocate', device, size[0], kind);
      check(vk.bind_image(device, texture.image, texture.memory), 'vkBindImageMemory');
      return texture;
    } catch (error) {
      releaseTexture(texture);
      throw error;
    }
  }

  function mipExtent(texture, level) {
    return [Math.max(1, texture.width >> level), Math.max(1, texture.height >> level),
      texture.dimension === '3d' ? Math.max(1, texture.depthOrArrayLayers >> level) : 1];
  }
  function aspectBits(texture, aspect = 'all') {
    const bit = { all: texture.info.aspects, 'depth-only': ASPECT.DEPTH, 'stencil-only': ASPECT.STENCIL }[aspect];
    if (!bit || (bit & texture.info.aspects) !== bit) {
      invalid('aspect', `${aspect} is unavailable for ${texture.format}`);
    }
    return bit;
  }

  function createView(texture, desc = {}) {
    const { format = texture.format, aspect = 'all', baseMipLevel = 0, baseArrayLayer = 0 } = desc;
    if (format !== texture.format) invalid('view.format', 'alternate view formats are unsupported');
    const dimension = desc.dimension ?? (texture.dimension !== '2d' ? texture.dimension :
      texture.layers === 1 ? '2d' : '2d-array');
    const mipLevelCount = desc.mipLevelCount ?? texture.mipLevelCount - baseMipLevel;
    const arrayLayerCount = desc.arrayLayerCount ?? ({ '2d-array': texture.layers - baseArrayLayer, cube: 6,
      'cube-array': texture.layers - baseArrayLayer }[dimension] ?? 1);
    if (!VIEW_DIMENSIONS[texture.dimension].includes(dimension)) invalid('view.dimension', `${dimension} is incompatible with the texture`);
    if (!integer(baseMipLevel, 0, texture.mipLevelCount - 1) ||
        !integer(mipLevelCount, 1, texture.mipLevelCount - baseMipLevel) ||
        !integer(baseArrayLayer, 0, texture.layers - 1) ||
        !integer(arrayLayerCount, 1, texture.layers - baseArrayLayer)) {
      invalid('view.range', 'subresource range exceeds the texture');
    }
    if (['1d', '2d', '3d'].includes(dimension) && arrayLayerCount !== 1) {
      invalid('view.arrayLayerCount', 'expected one layer');
    }
    if (dimension.startsWith('cube') && (texture.width !== texture.height || arrayLayerCount % 6 ||
        (dimension === 'cube' && arrayLayerCount !== 6) || texture.sampleCount !== 1)) {
      invalid('view.dimension', 'cube views need square textures and six layers per cube');
    }
    if (dimension === 'cube-array' && !(features & FEATURE.imageCubeArray)) {
      invalid('view.dimension', 'cube arrays are unsupported');
    }
    const aspectMask = aspectBits(texture, aspect);
    const words = Uint32Array.of(VIEW_TYPE[dimension], texture.vkFormat, aspectMask, baseMipLevel, mipLevelCount,
      baseArrayLayer, arrayLayerCount);
    const [width, height] = mipExtent(texture, baseMipLevel);
    const view = { handle: make('texture_view', device, texture.image, ptr(words)), texture, format, aspect: aspectMask,
      dimension, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount, width, height };
    texture.views.push(view);
    return view;
  }

  function createSampler(desc = {}) {
    const { addressModeU = 'clamp-to-edge', addressModeV = 'clamp-to-edge', addressModeW = 'clamp-to-edge',
      magFilter = 'nearest', minFilter = 'nearest', mipmapFilter = 'nearest', lodMinClamp = 0, lodMaxClamp = 32,
      compare, maxAnisotropy = 1 } = desc;
    const modes = [ADDRESS[addressModeU], ADDRESS[addressModeV], ADDRESS[addressModeW]];
    const filters = [FILTER[magFilter], FILTER[minFilter], FILTER[mipmapFilter]];
    if (modes.includes(undefined) || filters.includes(undefined)) {
      invalid('sampler', 'unsupported filter or address mode');
    }
    if (!Number.isFinite(lodMinClamp) || !Number.isFinite(lodMaxClamp) || lodMinClamp < 0 ||
        lodMaxClamp < lodMinClamp) {
      invalid('sampler.lod', 'expected 0 <= lodMinClamp <= lodMaxClamp');
    }
    if (!integer(maxAnisotropy, 1, 0xffff) || (maxAnisotropy > 1 && filters.includes(0))) {
      invalid('sampler.maxAnisotropy', 'anisotropy needs linear filters');
    }
    if (compare !== undefined && COMPARE[compare] === undefined) invalid('sampler.compare', 'unknown comparison');
    // WebGPU permits implementations to clamp anisotropy; unsupported adapters clamp to one.
    const anisotropy = features & FEATURE.samplerAnisotropy ? Math.min(maxAnisotropy, 16) : 1;
    const words = Uint32Array.of(...filters, ...modes, compare === undefined ? 0 : 1, COMPARE[compare] ?? 0,
      anisotropy > 1 ? 1 : 0);
    const lod = Float32Array.of(lodMinClamp, lodMaxClamp, anisotropy);
    return { handle: make('texture_sampler', device, ptr(words), ptr(lod)), comparison: compare !== undefined };
  }

  // Transition and clear every subresource on first use; WebGPU textures start as zeros.
  function initialize(command, texture, initialized) {
    if (texture.initialized || initialized.has(texture)) return;
    const range = [texture.info.aspects, 0, texture.mipLevelCount, 0, texture.layers];
    vk.subresource_barrier(command, texture.image, ptr(Uint32Array.of(0, GENERAL, TOP_STAGE, TRANSFER_STAGE,
      0, TRANSFER_WRITE, ...range)));
    vk.clear_image(command, texture.image, ptr(Uint32Array.from(range)));
    barrier(command);
    initialized.add(texture);
  }
  function clearRange(command, texture, aspect, baseMip, mips, baseLayer, layers) {
    vk.clear_image(command, texture.image, ptr(Uint32Array.of(aspect, baseMip, mips, baseLayer, layers)));
  }

  // copy: texture, buffer, offset, pitch (bytes), x, y, z, width, height, depth, rowsPerImage,
  // mipLevel, aspect, upload. Array layers use z/depth, as in WebGPU.
  function record(command, copy, initialized) {
    const { texture, buffer, offset, pitch, x = 0, y = 0, z = 0, width, height, depth = 1, mipLevel = 0,
      aspect = 'all', upload } = copy;
    const bit = aspectBits(texture, aspect);
    if (bit === (ASPECT.DEPTH | ASPECT.STENCIL)) {
      invalid('textureCopy.aspect', 'select one aspect of a combined format');
    }
    const texel = aspectBytes(texture.info, texture.vkFormat, bit);
    if (!texel || (bit === ASPECT.DEPTH && upload && texture.vkFormat !== 124 && texture.vkFormat !== 126)) {
      invalid('textureCopy.aspect', `${texture.format} ${aspect} is not copyable in this direction`);
    }
    if (texture.sampleCount !== 1) invalid('textureCopy.texture', 'multisampled textures are not copyable');
    if (!(texture.usage & (upload ? COPY_DST : COPY_SRC))) invalid('textureCopy.texture', 'missing copy usage');
    const [mipWidth, mipHeight, mipDepth] = mipExtent(texture, mipLevel);
    const volume = texture.dimension === '3d';
    if (!integer(mipLevel, 0, texture.mipLevelCount - 1) ||
        ![x, y, z, width, height, depth].every(n => integer(n, 0, 0xffffffff)) ||
        x + width > mipWidth || y + height > mipHeight || z + depth > (volume ? mipDepth : texture.layers)) {
      invalid('textureCopy', 'copy region exceeds the texture subresource');
    }
    if (pitch % texel || offset % texel || offset % 4) {
      invalid('textureCopy.layout', 'offset and pitch must align to texels');
    }
    if (!width || !height || !depth) return;
    initialize(command, texture, initialized);
    const rows = copy.rowsPerImage ?? height;
    const words = Uint32Array.of(offset % 2 ** 32, Math.floor(offset / 2 ** 32), pitch / texel, rows, bit, mipLevel,
      volume ? 0 : z, volume ? 1 : depth, x, y, volume ? z : 0, width, height, volume ? depth : 1);
    vk.copy_buffer_image(command, buffer.buffer, texture.image, upload ? 1 : 0, ptr(words));
    barrier(command);
  }

  return { createTexture, releaseTexture, createView, createSampler, releaseSampler(sampler) {
    vk.destroy_sampler(device, sampler.handle);
  }, record, initialize, clearRange, attachable, resolveFormat, mipExtent };
}
