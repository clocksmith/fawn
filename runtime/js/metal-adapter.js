// Opens the Metal addon and describes the GPU. Node and Bun load the same addon.
import { createRequire } from 'node:module';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { FEATURES } from './metal-features.js';
import { MetalDriver } from './metal-driver.js';

const INFO_WORDS = 24;
const NAME_BYTES = 256;
const INFO = Object.freeze({ registryLow: 0, registryHigh: 1, bufferLow: 2, bufferHigh: 3, appleFamily: 5, threadgroupMemory: 10, metal3: 17 });
const APPLE_FAMILY_M1 = 7;
const TWO_32 = 2 ** 32;
const LARGEST_BOUND_SIZE = TWO_32 - 4; // shaders read bound sizes as 32-bit numbers
const WORKGROUP_THREADS = 1024;
const SUBGROUP_SIZE = 32; // every Apple GPU, and what the C runtime reports

// The WebGPU defaults, except where every supported Apple GPU allows more. The uniform, storage and vertex buffers of one
// stage must fit 30 slots.
function adapterLimits(words) {
  const maxBufferSize = words[INFO.bufferLow] + words[INFO.bufferHigh] * TWO_32;
  const maxBindingSize = Math.min(maxBufferSize, LARGEST_BOUND_SIZE);
  return {
    maxTextureDimension1D: 16384, maxTextureDimension2D: 16384, maxTextureDimension3D: 2048, maxTextureArrayLayers: 2048,
    maxBindGroups: 4, maxBindGroupsPlusVertexBuffers: 24, maxBindingsPerBindGroup: 1000,
    maxDynamicUniformBuffersPerPipelineLayout: 12, maxDynamicStorageBuffersPerPipelineLayout: 10,
    maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 16,
    maxStorageBuffersPerShaderStage: 10, maxStorageBuffersInVertexStage: 10, maxStorageBuffersInFragmentStage: 10,
    maxStorageTexturesPerShaderStage: 8, maxStorageTexturesInVertexStage: 8, maxStorageTexturesInFragmentStage: 8,
    maxUniformBuffersPerShaderStage: 12, maxUniformBufferBindingSize: maxBindingSize, maxStorageBufferBindingSize: maxBindingSize,
    minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 32,
    maxVertexBuffers: 8, maxBufferSize, maxVertexAttributes: 30, maxVertexBufferArrayStride: 2048,
    maxInterStageShaderVariables: 31, maxColorAttachments: 8, maxColorAttachmentBytesPerSample: 128,
    maxComputeWorkgroupStorageSize: words[INFO.threadgroupMemory],
    maxComputeInvocationsPerWorkgroup: WORKGROUP_THREADS, maxComputeWorkgroupSizeX: WORKGROUP_THREADS,
    maxComputeWorkgroupSizeY: WORKGROUP_THREADS, maxComputeWorkgroupSizeZ: WORKGROUP_THREADS,
    maxComputeWorkgroupsPerDimension: 65535, maxImmediateSize: 64,
  };
}

/** The host module entry of DRIVER.md. Returns null when Metal has no matching GPU. */
function openAdapter({ abiPath = process.env.DOE_JS_METAL_NODE_ABI, adapterType = 'hardware' } = {}) {
  if (process.platform !== 'darwin' || adapterType !== 'hardware') return null;
  if (!abiPath?.startsWith('/')) throw new TypeError('Supply abiPath or set DOE_JS_METAL_NODE_ABI to an absolute path');
  const native = createRequire(import.meta.url)(abiPath).openTransport();
  try {
    const device = native.device();
    if (!device) { native.close(); return null; }
    const words = new Uint32Array(INFO_WORDS), name = new Uint8Array(NAME_BYTES);
    if (native.device_info(device, words, name, NAME_BYTES)) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
    if (words[INFO.appleFamily] < APPLE_FAMILY_M1) { native.close(); return null; }
    const description = new TextDecoder().decode(name.subarray(0, name.indexOf(0)));
    return {
      info: Object.freeze({ backend: 'metal', adapterType, vendor: 'apple', architecture: words[INFO.metal3] ? 'metal-3' : 'common-3',
        device: description, description,
        registryId: (BigInt(words[INFO.registryHigh]) << 32n | BigInt(words[INFO.registryLow])).toString(16),
        subgroupMinSize: SUBGROUP_SIZE, subgroupMaxSize: SUBGROUP_SIZE }),
      features: [...FEATURES],
      limits: adapterLimits(words),
      openDevice: ({ features, onLost }) => new MetalDriver(native, device, { features, onLost }),
      close: () => native.close(),
    };
  } catch (error) {
    native.close();
    throw error;
  }
}

export { openAdapter };
