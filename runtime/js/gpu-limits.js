// WebGPU limits and features: defaults, how a request is resolved, and the interface objects that show them.
import { toDictionary, toEnum, toSequence, toU64 } from './webidl.js';

const DEFAULT_LIMITS = Object.freeze({
  maxTextureDimension1D: 8192,
  maxTextureDimension2D: 8192,
  maxTextureDimension3D: 2048,
  maxTextureArrayLayers: 256,
  maxBindGroups: 4,
  maxBindGroupsPlusVertexBuffers: 24,
  maxBindingsPerBindGroup: 1000,
  maxDynamicUniformBuffersPerPipelineLayout: 8,
  maxDynamicStorageBuffersPerPipelineLayout: 4,
  maxSampledTexturesPerShaderStage: 16,
  maxSamplersPerShaderStage: 16,
  maxStorageBuffersPerShaderStage: 8,
  maxStorageBuffersInVertexStage: 8,
  maxStorageBuffersInFragmentStage: 8,
  maxStorageTexturesPerShaderStage: 4,
  maxStorageTexturesInVertexStage: 4,
  maxStorageTexturesInFragmentStage: 4,
  maxUniformBuffersPerShaderStage: 12,
  maxUniformBufferBindingSize: 65536,
  maxStorageBufferBindingSize: 134217728,
  minUniformBufferOffsetAlignment: 256,
  minStorageBufferOffsetAlignment: 256,
  maxVertexBuffers: 8,
  maxBufferSize: 268435456,
  maxVertexAttributes: 16,
  maxVertexBufferArrayStride: 2048,
  maxInterStageShaderVariables: 16,
  maxColorAttachments: 8,
  maxColorAttachmentBytesPerSample: 32,
  maxComputeWorkgroupStorageSize: 16384,
  maxComputeInvocationsPerWorkgroup: 256,
  maxComputeWorkgroupSizeX: 256,
  maxComputeWorkgroupSizeY: 256,
  maxComputeWorkgroupSizeZ: 64,
  maxComputeWorkgroupsPerDimension: 65535,
  maxImmediateSize: 64,
});
const LIMIT_NAMES = Object.freeze(Object.keys(DEFAULT_LIMITS));
const ALIGNMENT_LIMITS = Object.freeze(new Set(['minUniformBufferOffsetAlignment', 'minStorageBufferOffsetAlignment']));
const MAX_ALIGNMENT = 2 ** 31;
// Core devices have no separate vertex and fragment stage limits: raising one of a group raises the others.
const STAGE_LIMITS = Object.freeze(['maxStorageBuffers', 'maxStorageTextures'].map(name =>
  [`${name}PerShaderStage`, `${name}InVertexStage`, `${name}InFragmentStage`]));

const CORE_FEATURE = 'core-features-and-limits';
/** Every feature name the frontend knows how to validate. */
const FEATURE_NAMES = Object.freeze(new Set([
  CORE_FEATURE, 'depth-clip-control', 'depth32float-stencil8', 'texture-compression-bc',
  'texture-compression-bc-sliced-3d', 'texture-compression-etc2', 'texture-compression-astc',
  'texture-compression-astc-sliced-3d', 'timestamp-query', 'indirect-first-instance', 'shader-f16',
  'rg11b10ufloat-renderable', 'bgra8unorm-storage', 'float32-filterable', 'float32-blendable',
  'clip-distances', 'dual-source-blending', 'subgroups', 'texture-formats-tier1', 'texture-formats-tier2',
  'primitive-index', 'texture-component-swizzle', 'subgroup-size-control',
]));
// Enabling the first feature also enables the second.
const IMPLIED_FEATURES = Object.freeze([
  ['texture-formats-tier2', 'texture-formats-tier1'],
  ['texture-formats-tier1', 'rg11b10ufloat-renderable'],
  ['texture-compression-bc-sliced-3d', 'texture-compression-bc'],
  ['texture-compression-astc-sliced-3d', 'texture-compression-astc'],
  ['subgroup-size-control', 'subgroups'],
]);

function isPowerOfTwo(value) {
  return value > 0 && Number.isInteger(Math.log2(value));
}

/** Adapter limits as a complete table: unknown names dropped, missing ones at the WebGPU default. */
function completeLimits(reported) {
  const limits = { ...DEFAULT_LIMITS };
  for (const name of LIMIT_NAMES) if (reported[name] !== undefined) limits[name] = reported[name];
  return Object.freeze(limits);
}

/** Convert `requiredLimits` per WebIDL. Names are checked later: an unknown one is an OperationError. */
function convertRequiredLimits(value) {
  const requested = new Map();
  if (value === undefined) return requested;
  const record = toDictionary(value, 'requiredLimits');
  for (const name of Object.keys(record)) {
    if (record[name] !== undefined) requested.set(name, toU64(record[name], `requiredLimits.${name}`));
  }
  return requested;
}

/** Device limits for a request, or an error message. */
function resolveLimits(requested, supported) {
  const limits = { ...DEFAULT_LIMITS };
  for (const [name, value] of requested) {
    if (!Object.hasOwn(DEFAULT_LIMITS, name)) return { problem: `requiredLimits.${name} is not a known limit` };
    if (ALIGNMENT_LIMITS.has(name)) {
      if (!isPowerOfTwo(value) || value >= MAX_ALIGNMENT) {
        return { problem: `requiredLimits.${name} must be a power of two` };
      }
      if (value < supported[name]) {
        return { problem: `requiredLimits.${name} is ${value}, the adapter needs ${supported[name]}` };
      }
      limits[name] = Math.min(limits[name], value);
    } else {
      if (value > supported[name]) {
        return { problem: `requiredLimits.${name} is ${value}, the adapter has ${supported[name]}` };
      }
      limits[name] = Math.max(limits[name], value);
    }
  }
  for (const names of STAGE_LIMITS) {
    const value = Math.max(...names.map(name => limits[name]));
    for (const name of names) limits[name] = Math.min(value, supported[name]);
  }
  return { limits: Object.freeze(limits) };
}

function convertRequiredFeatures(value) {
  return value === undefined
    ? []
    : toSequence(value, 'requiredFeatures', (item, path) => toEnum(item, FEATURE_NAMES, path));
}

/** The full set of enabled features for a request, with implied ones. */
function resolveFeatures(requested) {
  const features = new Set([CORE_FEATURE, ...requested]);
  for (const [feature, implied] of IMPLIED_FEATURES) if (features.has(feature)) features.add(implied);
  return features;
}

const CREATE = Symbol('create');

class GPUSupportedLimits {
  #values;

  constructor(key, values) {
    if (key !== CREATE) throw new TypeError('Illegal constructor');
    this.#values = values;
  }

  static {
    for (const name of LIMIT_NAMES) {
      Object.defineProperty(this.prototype, name, {
        get() { return this.#values[name]; }, enumerable: true, configurable: true,
      });
    }
    Object.defineProperty(this.prototype, Symbol.toStringTag, { value: 'GPUSupportedLimits', configurable: true });
  }
}

/** A read-only setlike<DOMString>. */
class GPUSupportedFeatures {
  #names;

  constructor(key, names) {
    if (key !== CREATE) throw new TypeError('Illegal constructor');
    this.#names = new Set(names);
  }

  get size() { return this.#names.size; }
  has(name) { return this.#names.has(`${name}`); }
  keys() { return this.#names.keys(); }
  values() { return this.#names.values(); }
  entries() { return this.#names.entries(); }
  [Symbol.iterator]() { return this.#names.values(); }
  forEach(callback, thisArgument) {
    for (const name of this.#names) callback.call(thisArgument, name, name, this);
  }
  get [Symbol.toStringTag]() { return 'GPUSupportedFeatures'; }
}
class WGSLLanguageFeatures extends GPUSupportedFeatures {
  get [Symbol.toStringTag]() { return 'WGSLLanguageFeatures'; }
}

const createLimits = values => new GPUSupportedLimits(CREATE, values);
const createFeatures = names => new GPUSupportedFeatures(CREATE, names);
const createLanguageFeatures = names => new WGSLLanguageFeatures(CREATE, names);

export {
  CORE_FEATURE, FEATURE_NAMES, GPUSupportedFeatures, GPUSupportedLimits, LIMIT_NAMES,
  WGSLLanguageFeatures, completeLimits, convertRequiredFeatures, convertRequiredLimits, createFeatures,
  createLanguageFeatures, createLimits, resolveFeatures, resolveLimits,
};
