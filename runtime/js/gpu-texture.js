// GPUTexture and GPUTextureView: descriptor conversion, validation and defaults.
import { describe, requireFormatFeature } from './gpu-core.js';
import { GPUTextureUsage } from './gpu-constants.js';
import { failValidation } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, stateOf } from './gpu-object.js';
import { TEXTURE_FORMAT_NAMES, areViewCompatible, resolveAspectFormat } from './texture-formats.js';
import { required, toDictionary, toEnum, toExtent3D, toLabel, toSequence, toU32, toUSVString } from './webidl.js';

const { TEXTURE_BINDING, STORAGE_BINDING, RENDER_ATTACHMENT, TRANSIENT_ATTACHMENT } = GPUTextureUsage;
const ALL_USAGES = Object.values(GPUTextureUsage).reduce((all, bit) => all | bit, 0);
const DIMENSIONS = Object.freeze(new Set(['1d', '2d', '3d']));
const VIEW_DIMENSIONS = Object.freeze(new Set(['1d', '2d', '2d-array', 'cube', 'cube-array', '3d']));
const ASPECTS = Object.freeze(new Set(['all', 'stencil-only', 'depth-only']));
const MULTISAMPLE_COUNT = 4;
const CUBE_FACES = 6;
const IDENTITY_SWIZZLE = 'rgba';
const SWIZZLE = /^[rgba01]{4}$/;
const SWIZZLE_FEATURE = 'texture-component-swizzle';

/** Largest mip count of a texture of this size. */
function maxMipLevels(dimension, width, height, depth) {
  if (dimension === '1d') return 1;
  return Math.floor(Math.log2(Math.max(width, height, dimension === '3d' ? depth : 1))) + 1;
}

/** Size of one mip level; array layers do not shrink. */
const isStorageFormat = ({ storage }) => Object.values(storage).includes(true);

function mipExtent(texture, level) {
  return {
    width: Math.max(1, Math.floor(texture.width / 2 ** level)),
    height: Math.max(1, Math.floor(texture.height / 2 ** level)),
    depth:
      texture.dimension === '3d'
        ? Math.max(1, Math.floor(texture.depthOrArrayLayers / 2 ** level))
        : texture.depthOrArrayLayers,
  };
}

/** Mip size rounded up to whole blocks, as copies address it. */
function physicalExtent(texture, level) {
  const { info } = texture;
  const extent = mipExtent(texture, level);
  return {
    width: Math.ceil(extent.width / info.blockWidth) * info.blockWidth,
    height: Math.ceil(extent.height / info.blockHeight) * info.blockHeight,
    depth: extent.depth,
  };
}

function validateSize(core, { dimension, width, height, depthOrArrayLayers, mipLevelCount, sampleCount }, info) {
  const { limits } = core;
  if (width === 0 || height === 0 || depthOrArrayLayers === 0 || mipLevelCount === 0) {
    failValidation('descriptor.size', 'width, height, layers and mipLevelCount must not be zero');
  }
  if (sampleCount !== 1 && sampleCount !== MULTISAMPLE_COUNT) {
    failValidation('descriptor.sampleCount', 'must be 1 or 4');
  }
  const max = { '1d': [limits.maxTextureDimension1D, 1, 1],
    '2d': [limits.maxTextureDimension2D, limits.maxTextureDimension2D, limits.maxTextureArrayLayers],
    '3d': [limits.maxTextureDimension3D, limits.maxTextureDimension3D, limits.maxTextureDimension3D] }[dimension];
  if (width > max[0] || height > max[1] || depthOrArrayLayers > max[2]) {
    failValidation(
      'descriptor.size',
      `[${width}, ${height}, ${depthOrArrayLayers}] is larger than ${dimension} textures may be ([${max}])`
    );
  }
  if (width % info.blockWidth !== 0 || height % info.blockHeight !== 0) {
    failValidation('descriptor.size', `must be whole ${info.blockWidth}x${info.blockHeight} blocks of ${info.name}`);
  }
  if (mipLevelCount > maxMipLevels(dimension, width, height, depthOrArrayLayers)) {
    failValidation('descriptor.mipLevelCount', `${mipLevelCount} levels are too many for this size`);
  }
}

function validateTexture(core, descriptor) {
  const { dimension, format, usage, sampleCount, mipLevelCount, depthOrArrayLayers, viewFormats } = descriptor;
  const caps = core.format(format);
  const { info } = caps;
  if (usage === 0 || (usage & ~ALL_USAGES) !== 0) {
    failValidation('descriptor.usage', `0x${usage.toString(16)} is not a valid usage`);
  }
  validateSize(core, descriptor, info);
  if (dimension === '1d' && (sampleCount !== 1 || info.isCompressed || !info.hasColor)) {
    failValidation('descriptor.format', `1d textures cannot be multisampled, compressed or depth-stencil (${format})`);
  }
  if (dimension === '3d' && (sampleCount !== 1 || !caps.supports3D)) {
    failValidation('descriptor.format', `3d textures cannot be multisampled or use ${format}`);
  }
  if (sampleCount > 1) {
    if (mipLevelCount !== 1 || depthOrArrayLayers !== 1) {
      failValidation('descriptor.sampleCount', 'multisampled textures have one level and one layer');
    }
    if ((usage & STORAGE_BINDING) !== 0 || (usage & RENDER_ATTACHMENT) === 0) {
      failValidation(
        'descriptor.usage',
        'multisampled textures need RENDER_ATTACHMENT and cannot have STORAGE_BINDING'
      );
    }
    if (!caps.multisampled) failValidation('descriptor.format', `${format} cannot be multisampled`);
  }
  if ((usage & RENDER_ATTACHMENT) !== 0 && (!caps.renderable || dimension === '1d')) {
    failValidation('descriptor.usage', `${dimension} ${format} textures cannot be render attachments`);
  }
  if ((usage & STORAGE_BINDING) !== 0 && !isStorageFormat(caps)) {
    failValidation('descriptor.usage', `${format} cannot be a storage texture`);
  }
  if ((usage & TRANSIENT_ATTACHMENT) !== 0) {
    if (usage !== (TRANSIENT_ATTACHMENT | RENDER_ATTACHMENT)) {
      failValidation('descriptor.usage', 'TRANSIENT_ATTACHMENT combines only with RENDER_ATTACHMENT');
    }
    if (viewFormats.length !== 0) {
      failValidation('descriptor.viewFormats', 'must be empty for transient attachments');
    }
    if (dimension !== '2d' || mipLevelCount !== 1 || depthOrArrayLayers !== 1) {
      failValidation('descriptor.usage', 'transient attachments are 2d with one level and one layer');
    }
  }
  viewFormats.forEach((viewFormat, i) => {
    if (!areViewCompatible(viewFormat, format)) {
      failValidation(`descriptor.viewFormats[${i}]`, `${viewFormat} is not compatible with ${format}`);
    }
  });
}

class GPUTexture extends GPUObjectBase {
  get width() { return stateOf(this, KIND.TEXTURE).width; }
  get height() { return stateOf(this, KIND.TEXTURE).height; }
  get depthOrArrayLayers() { return stateOf(this, KIND.TEXTURE).depthOrArrayLayers; }
  get mipLevelCount() { return stateOf(this, KIND.TEXTURE).mipLevelCount; }
  get sampleCount() { return stateOf(this, KIND.TEXTURE).sampleCount; }
  get dimension() { return stateOf(this, KIND.TEXTURE).dimension; }
  get format() { return stateOf(this, KIND.TEXTURE).format; }
  get usage() { return stateOf(this, KIND.TEXTURE).usage; }
  // Only compatibility-mode devices use the value; a core device always reports undefined.
  get textureBindingViewDimension() { return undefined; }

  createView(descriptor) { return new GPUTextureView(CONSTRUCT, createView(stateOf(this, KIND.TEXTURE), descriptor)); }

  destroy() {
    const state = stateOf(this, KIND.TEXTURE);
    if (state.destroyed) return;
    state.destroyed = true;
    state.device.resourceEpoch++;
    if (state.native !== null) state.device.releaseNow(state, 'destroyTexture', state.native);
  }
}
defineInterface(GPUTexture);

class GPUTextureView extends GPUObjectBase {}
defineInterface(GPUTextureView);

/** Exists so that code can test for it. No host here has a video source to import. */
class GPUExternalTexture extends GPUObjectBase {}
defineInterface(GPUExternalTexture);

function createTexture(core, rawDescriptor) {
  const raw = toDictionary(rawDescriptor, 'descriptor');
  const label = toLabel(raw);
  const dimension = raw.dimension === undefined ? '2d' : toEnum(raw.dimension, DIMENSIONS, 'descriptor.dimension');
  const format = toEnum(required(raw.format, 'descriptor.format'), TEXTURE_FORMAT_NAMES, 'descriptor.format');
  const mipLevelCount = raw.mipLevelCount === undefined ? 1 : toU32(raw.mipLevelCount, 'descriptor.mipLevelCount');
  const sampleCount = raw.sampleCount === undefined ? 1 : toU32(raw.sampleCount, 'descriptor.sampleCount');
  const [width, height, depthOrArrayLayers] = toExtent3D(required(raw.size, 'descriptor.size'), 'descriptor.size');
  const usage = toU32(required(raw.usage, 'descriptor.usage'), 'descriptor.usage');
  const viewFormats = raw.viewFormats === undefined ? [] : toSequence(raw.viewFormats, 'descriptor.viewFormats',
    (item, path) => toEnum(item, TEXTURE_FORMAT_NAMES, path));
  if (raw.textureBindingViewDimension !== undefined) {
    toEnum(raw.textureBindingViewDimension, VIEW_DIMENSIONS, 'descriptor.textureBindingViewDimension');
  }
  requireFormatFeature(core, format, 'descriptor.format');
  viewFormats.forEach((name, i) => requireFormatFeature(core, name, `descriptor.viewFormats[${i}]`));
  const descriptor = {
    label,
    dimension,
    format,
    width,
    height,
    depthOrArrayLayers,
    mipLevelCount,
    sampleCount,
    usage,
    viewFormats,
  };
  const state = {
    kind: KIND.TEXTURE,
    label,
    device: core,
    valid: false,
    native: null,
    width,
    height,
    depthOrArrayLayers,
    mipLevelCount,
    sampleCount,
    dimension,
    format,
    usage,
    viewFormats,
    info: core.format(format).info,
    layers: dimension === '2d' ? depthOrArrayLayers : 1,
    destroyed: false,
  };
  if (core.isLost) return new GPUTexture(CONSTRUCT, state);
  try {
    validateTexture(core, descriptor);
    state.native = core.driver.createTexture(descriptor);
    state.valid = true;
    core.releaseWhenUnused(state, 'destroyTexture', state.native);
  } catch (error) {
    core.capture(error);
  }
  return new GPUTexture(CONSTRUCT, state);
}

// === Views ===

function convertViewDescriptor(core, value) {
  const raw = toDictionary(value, 'descriptor');
  const optionalU32 = (name, fallback) => (raw[name] === undefined ? fallback : toU32(raw[name], `descriptor.${name}`));
  const descriptor = {
    label: toLabel(raw),
    arrayLayerCount: optionalU32('arrayLayerCount', undefined),
    aspect: raw.aspect === undefined ? 'all' : toEnum(raw.aspect, ASPECTS, 'descriptor.aspect'),
    baseArrayLayer: optionalU32('baseArrayLayer', 0),
    baseMipLevel: optionalU32('baseMipLevel', 0),
    dimension: raw.dimension === undefined ? undefined : toEnum(raw.dimension, VIEW_DIMENSIONS, 'descriptor.dimension'),
    format: raw.format === undefined ? undefined : toEnum(raw.format, TEXTURE_FORMAT_NAMES, 'descriptor.format'),
    mipLevelCount: optionalU32('mipLevelCount', undefined),
    swizzle: raw.swizzle === undefined ? IDENTITY_SWIZZLE : toUSVString(raw.swizzle),
    usage: optionalU32('usage', 0),
  };
  if (!SWIZZLE.test(descriptor.swizzle)) {
    throw new TypeError(`descriptor.swizzle: "${descriptor.swizzle}" must be four of r, g, b, a, 0 and 1`);
  }
  if (descriptor.format !== undefined) requireFormatFeature(core, descriptor.format, 'descriptor.format');
  return descriptor;
}

/** Fill in the defaults that depend on the texture. */
function resolveViewDefaults(texture, descriptor) {
  const { dimension, depthOrArrayLayers } = texture;
  const resolved = { ...descriptor };
  resolved.format ??= resolveAspectFormat(texture.format, descriptor.aspect) ?? texture.format;
  resolved.mipLevelCount ??= Math.max(0, texture.mipLevelCount - descriptor.baseMipLevel);
  if (resolved.dimension === undefined) {
    resolved.dimension = dimension !== '2d' ? dimension : depthOrArrayLayers === 1 ? '2d' : '2d-array';
  }
  if (resolved.arrayLayerCount === undefined) {
    if (resolved.dimension === 'cube') resolved.arrayLayerCount = CUBE_FACES;
    else if (resolved.dimension === '2d-array' || resolved.dimension === 'cube-array') {
      resolved.arrayLayerCount = Math.max(0, texture.layers - descriptor.baseArrayLayer);
    } else resolved.arrayLayerCount = 1;
  }
  if (resolved.usage === 0) resolved.usage = texture.usage;
  return resolved;
}

function validateViewDimension(texture, view) {
  const { dimension, arrayLayerCount } = view;
  const isMultisampled = texture.sampleCount > 1;
  if (isMultisampled && dimension !== '2d') {
    failValidation('descriptor.dimension', 'multisampled textures only have 2d views');
  }
  const needed = dimension === '1d' || dimension === '3d' ? dimension : '2d';
  if (texture.dimension !== needed) {
    failValidation('descriptor.dimension', `a ${texture.dimension} texture has no ${dimension} view`);
  }
  if ((dimension === '1d' || dimension === '2d' || dimension === '3d') && arrayLayerCount !== 1) {
    failValidation('descriptor.arrayLayerCount', `a ${dimension} view has one layer, not ${arrayLayerCount}`);
  }
  if (dimension === 'cube' && arrayLayerCount !== CUBE_FACES) {
    failValidation('descriptor.arrayLayerCount', 'a cube view has 6 layers');
  }
  if (dimension === 'cube-array' && arrayLayerCount % CUBE_FACES !== 0) {
    failValidation('descriptor.arrayLayerCount', 'a cube-array view needs a multiple of 6 layers');
  }
  if (dimension.startsWith('cube') && texture.width !== texture.height) {
    failValidation('descriptor.dimension', 'cube views need square textures');
  }
}

function validateView(core, texture, view) {
  if (!texture.valid) failValidation('texture', `${describe(texture, 'GPUTexture')} is invalid`);
  const { format, aspect, usage, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount } = view;
  const aspectFormat = resolveAspectFormat(texture.format, aspect);
  if (aspectFormat === undefined) failValidation('descriptor.aspect', `${texture.format} has no ${aspect} aspect`);
  if (aspect === 'all') {
    if (format !== texture.format && !texture.viewFormats.includes(format)) {
      failValidation('descriptor.format', `${format} is neither the texture's format nor one of its viewFormats`);
    }
  } else if (format !== aspectFormat) {
    failValidation('descriptor.format', `the ${aspect} aspect of ${texture.format} is ${aspectFormat}, not ${format}`);
  }
  if ((usage & ~texture.usage) !== 0) failValidation('descriptor.usage', "must be a subset of the texture's usage");
  if ((texture.usage & TRANSIENT_ATTACHMENT) !== 0 && usage !== texture.usage) {
    failValidation('descriptor.usage', 'a view of a transient attachment must keep all its usages');
  }
  const caps = core.format(format);
  if ((usage & RENDER_ATTACHMENT) !== 0 && !caps.renderable) {
    failValidation('descriptor.usage', `${format} is not renderable`);
  }
  if ((usage & STORAGE_BINDING) !== 0 && !isStorageFormat(caps)) {
    failValidation('descriptor.usage', `${format} cannot be a storage texture`);
  }
  if (mipLevelCount === 0 || baseMipLevel + mipLevelCount > texture.mipLevelCount) {
    failValidation('descriptor.mipLevelCount', `levels ${baseMipLevel}+${mipLevelCount} are outside the texture`);
  }
  if (arrayLayerCount === 0 || baseArrayLayer + arrayLayerCount > texture.layers) {
    failValidation('descriptor.arrayLayerCount', `layers ${baseArrayLayer}+${arrayLayerCount} are outside the texture`);
  }
  validateViewDimension(texture, view);
  if (view.swizzle !== IDENTITY_SWIZZLE && !core.features.has(SWIZZLE_FEATURE)) {
    failValidation('descriptor.swizzle', `needs the feature "${SWIZZLE_FEATURE}"`);
  }
}

/** View state for a texture state and an app descriptor. */
function createView(texture, rawDescriptor) {
  const core = texture.device;
  const descriptor = resolveViewDefaults(texture, convertViewDescriptor(core, rawDescriptor));
  const extent = mipExtent(texture, descriptor.baseMipLevel);
  const state = {
    ...descriptor, kind: KIND.TEXTURE_VIEW, device: core, valid: false, native: null, texture,
    // Size of the attached level when this view is a render attachment.
    width: extent.width, height: extent.height, depth: extent.depth,
    aspects: viewAspects(texture.info, descriptor.aspect),
  };
  if (core.isLost) return state;
  try {
    validateView(core, texture, descriptor);
    // A destroyed texture still makes valid views; nothing using them can be submitted.
    if (!texture.destroyed) {
      state.native = core.driver.createTextureView(texture.native, descriptor);
      core.releaseWhenUnused(state, 'releaseTextureView', state.native);
    }
    state.valid = true;
  } catch (error) {
    core.capture(error);
  }
  return state;
}

/** The view a texture stands for where the API accepts a texture in place of a view. */
function defaultView(texture) {
  texture.defaultView ??= createView(texture, undefined);
  return texture.defaultView;
}

const ASPECT = Object.freeze({ COLOR: 1, DEPTH: 1, STENCIL: 2 });
function viewAspects(info, aspect) {
  if (info.hasColor) return ASPECT.COLOR;
  const present = (info.hasDepth ? ASPECT.DEPTH : 0) | (info.hasStencil ? ASPECT.STENCIL : 0);
  return aspect === 'depth-only'
    ? present & ASPECT.DEPTH
    : aspect === 'stencil-only'
      ? present & ASPECT.STENCIL
      : present;
}

export {
  ASPECT, ASPECTS, GPUExternalTexture, GPUTexture, GPUTextureView, IDENTITY_SWIZZLE, VIEW_DIMENSIONS,
  createTexture, createView, defaultView, physicalExtent,
};
