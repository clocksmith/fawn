// Message formats between native-abi.c and native-abi-bridge.js: webgpu.h enum values and packed structures.
import assert from 'node:assert/strict';
import { GPUInternalError, GPUOutOfMemoryError, GPUValidationError } from './gpu-errors.js';

// === Values of the pinned webgpu.h ===

// The WGPU…Status enums agree on these.
const STATUS = Object.freeze({ SUCCESS: 1, CANCELLED: 2, ERROR: 3, ABORTED: 4 });
const PIPELINE_STATUS = Object.freeze({ VALIDATION: 3, INTERNAL: 4 });
const ERROR_TYPE = Object.freeze({ NONE: 1, VALIDATION: 2, OUT_OF_MEMORY: 3, INTERNAL: 4, UNKNOWN: 5 });
const MESSAGE_TYPE = Object.freeze({ error: 1, warning: 2, info: 3 });
const UNDEFINED_U32 = 0xffffffffn;
const UNDEFINED_U64 = 0xffffffffffffffffn;

// Lists whose index is the enum value.
const ERROR_FILTERS = Object.freeze([undefined, 'validation', 'out-of-memory', 'internal']);
const FEATURE_LEVELS = Object.freeze([undefined, 'compatibility', 'core']);
const BUFFER_TYPES = Object.freeze([undefined, 'uniform', 'uniform', 'storage', 'read-only-storage']); // an unset type is uniform
const ADDRESS_MODES = Object.freeze([undefined, 'clamp-to-edge', 'repeat', 'mirror-repeat']);
const FILTERS = Object.freeze([undefined, 'nearest', 'linear']);
const COMPARE_FUNCTIONS = Object.freeze([
  undefined, 'never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always',
]);
const FEATURE_NAMES = Object.freeze([
  undefined, 'core-features-and-limits', 'depth-clip-control', 'depth32float-stencil8',
  'texture-compression-bc', 'texture-compression-bc-sliced-3d', 'texture-compression-etc2',
  'texture-compression-astc', 'texture-compression-astc-sliced-3d', 'timestamp-query',
  'indirect-first-instance', 'shader-f16', 'rg11b10ufloat-renderable', 'bgra8unorm-storage',
  'float32-filterable', 'float32-blendable', 'clip-distances', 'dual-source-blending',
  'subgroups', 'texture-formats-tier1', 'texture-formats-tier2', 'primitive-index',
  'texture-component-swizzle', 'subgroup-size-control', 'texture-compression-unaligned',
  'atomic-vec2u-min-max',
]);

// === Limits ===

// In the order of ABI_LIMIT_FIELDS in native-abi.c, each sent as 64 bits.
const LIMIT_NAMES = Object.freeze([
  'maxTextureDimension1D', 'maxTextureDimension2D', 'maxTextureDimension3D', 'maxTextureArrayLayers', 'maxBindGroups',
  'maxBindGroupsPlusVertexBuffers', 'maxBindingsPerBindGroup', 'maxDynamicUniformBuffersPerPipelineLayout',
  'maxDynamicStorageBuffersPerPipelineLayout', 'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage',
  'maxStorageBuffersPerShaderStage', 'maxStorageTexturesPerShaderStage', 'maxUniformBuffersPerShaderStage',
  'maxUniformBufferBindingSize', 'maxStorageBufferBindingSize', 'minUniformBufferOffsetAlignment',
  'minStorageBufferOffsetAlignment', 'maxVertexBuffers', 'maxBufferSize', 'maxVertexAttributes',
  'maxVertexBufferArrayStride', 'maxInterStageShaderVariables', 'maxColorAttachments',
  'maxColorAttachmentBytesPerSample', 'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ',
  'maxComputeWorkgroupsPerDimension', 'maxImmediateSize',
]);
const WIDE_LIMITS = new Set(['maxUniformBufferBindingSize', 'maxStorageBufferBindingSize', 'maxBufferSize']);
const LIMIT_BYTES = 8;
const undefinedLimit = name => (WIDE_LIMITS.has(name) ? UNDEFINED_U64 : UNDEFINED_U32);

function packLimits(limits) {
  const bytes = Buffer.alloc(LIMIT_NAMES.length * LIMIT_BYTES);
  LIMIT_NAMES.forEach((name, index) => {
    bytes.writeBigUInt64LE(limits[name] === undefined ? undefinedLimit(name) : BigInt(limits[name]), index * LIMIT_BYTES);
  });
  return bytes;
}

function readLimits(payload) {
  const limits = {};
  LIMIT_NAMES.forEach((name, index) => {
    const value = payload.readBigUInt64LE(index * LIMIT_BYTES);
    if (value === undefinedLimit(name)) return;
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`Unrepresentable required limit ${name}`);
    limits[name] = Number(value);
  });
  return limits;
}

// === Descriptors from C ===

function enumName(names, value, what) {
  if (!Object.hasOwn(names, value)) throw new TypeError(`Unknown native ${what} ${value}`);
  return names[value];
}

function readDeviceDescriptor(payload, featureCount, labelBytes, queueLabelBytes, hasLimits) {
  let position = hasLimits ? LIMIT_NAMES.length * LIMIT_BYTES : 0;
  const requiredLimits = hasLimits ? readLimits(payload) : {};
  const requiredFeatures = Array.from({ length: featureCount }, (_, index) => {
    const name = FEATURE_NAMES[payload.readUInt32LE(position + index * 4)];
    if (!name) throw new TypeError('Unknown required WebGPU feature');
    return name;
  });
  position += featureCount * 4;
  assert.equal(payload.length, position + labelBytes + queueLabelBytes);
  return {
    requiredLimits, requiredFeatures,
    label: payload.toString('utf8', position, position + labelBytes),
    defaultQueue: { label: payload.toString('utf8', position + labelBytes) },
  };
}

function readSamplerDescriptor(payload) {
  const member = (index, names) => enumName(names, payload.readUInt32LE(index * 4), 'sampler enum');
  return {
    addressModeU: member(0, ADDRESS_MODES), addressModeV: member(1, ADDRESS_MODES), addressModeW: member(2, ADDRESS_MODES),
    magFilter: member(3, FILTERS), minFilter: member(4, FILTERS), mipmapFilter: member(5, FILTERS),
    compare: member(6, COMPARE_FUNCTIONS),
    maxAnisotropy: payload.readUInt32LE(28), lodMinClamp: payload.readFloatLE(32), lodMaxClamp: payload.readFloatLE(36),
    label: payload.toString('utf8', 40),
  };
}

const ENTRY_BYTES = 24;

function readEntries(payload, count, read) {
  return Array.from({ length: count }, (_, index) => read(payload.subarray(index * ENTRY_BYTES, (index + 1) * ENTRY_BYTES)));
}

function readLayoutEntries(payload, count) {
  return readEntries(payload, count, entry => ({
    binding: entry.readUInt32LE(0),
    visibility: entry.readUInt32LE(4),
    buffer: {
      type: enumName(BUFFER_TYPES, entry.readUInt32LE(8), 'buffer binding type'),
      hasDynamicOffset: Boolean(entry.readUInt32LE(12)),
      minBindingSize: Number(entry.readBigUInt64LE(16)),
    },
  }));
}

/** `bufferOf` turns a handle into its buffer. */
function readGroupEntries(payload, count, bufferOf) {
  return readEntries(payload, count, entry => {
    const size = entry.readBigUInt64LE(16);
    return {
      binding: entry.readUInt32LE(0),
      resource: { buffer: bufferOf(entry.readUInt32LE(4)), offset: Number(entry.readBigUInt64LE(8)),
        size: size === UNDEFINED_U64 ? undefined : Number(size) },
    };
  });
}

/** Overridable constants: the key's byte length, the value as a double, then the key. */
function readConstants(payload, start) {
  const constants = Object.create(null);
  for (let offset = start; offset < payload.length;) {
    const keyStart = offset + 12;
    const keyEnd = keyStart + payload.readUInt32LE(offset);
    constants[payload.toString('utf8', keyStart, keyEnd)] = payload.readDoubleLE(offset + 4);
    offset = keyEnd;
  }
  return constants;
}

function readWords(payload) {
  return Array.from({ length: payload.length / 4 }, (_, index) => payload.readUInt32LE(index * 4));
}

// === Records to C ===

function errorTypeOf(error) {
  if (!error) return ERROR_TYPE.NONE;
  if (error instanceof GPUValidationError) return ERROR_TYPE.VALIDATION;
  if (error instanceof GPUOutOfMemoryError) return ERROR_TYPE.OUT_OF_MEMORY;
  if (error instanceof GPUInternalError) return ERROR_TYPE.INTERNAL;
  return ERROR_TYPE.UNKNOWN;
}

/** Some 32-bit words, the byte length of a text, and the text. */
function packRecord(words, text) {
  const bytes = Buffer.from(text, 'utf8');
  return Buffer.concat([Buffer.from(Uint32Array.of(...words, bytes.length).buffer), bytes]);
}

const packError = ({ deviceId, type, message }) => packRecord([deviceId, type], message);
const packFuture = ({ token, status, errorType, resultId, message }) =>
  packRecord([token, 1, status, errorType, resultId], message);

// JavaScript locates diagnostics in UTF-16 code units, webgpu.h in UTF-8 bytes.
function packCompilationMessages(source, messages) {
  return Buffer.concat(messages.map(({ type, message, lineNum, linePos, offset, length }) => {
    const column = linePos ? 1 + Buffer.byteLength(source.slice(offset - linePos + 1, offset)) : 0;
    const start = Buffer.byteLength(source.slice(0, offset));
    const size = Buffer.byteLength(source.slice(offset, offset + length));
    return packRecord([MESSAGE_TYPE[type], lineNum, column, start, size], message);
  }));
}

export {
  ERROR_FILTERS, ERROR_TYPE, FEATURE_LEVELS, FEATURE_NAMES, PIPELINE_STATUS, STATUS, errorTypeOf,
  packCompilationMessages, packError, packFuture, packLimits, readConstants, readDeviceDescriptor, readGroupEntries,
  readLayoutEntries, readSamplerDescriptor, readWords,
};
