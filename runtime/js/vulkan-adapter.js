// Opens the Vulkan addon, picks a GPU and describes it. Node, Bun and Deno load the same addon.
import { createRequire } from 'node:module';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { DEVICE_TYPE, QUEUE_FLAG } from './vulkan-constants.js';
import { VulkanDriver } from './vulkan-driver.js';
import { webgpuFeatures } from './vulkan-features.js';
import { selectFormats } from './vulkan-names.js';
import { wide } from './vulkan-objects.js';
import { spirvTarget } from './wgsl-spirv-target.js';

// Sizes and order of what doe_js_vk_adapter in vulkan-abi.c writes.
const ADAPTER_WORDS = 192;
const LIMIT_COUNT = 64;
const NAME_BYTES = 256;
const FEATURE_WORDS = 2;
const FORMAT_WORDS = 3;
const FORMAT_WORD = Object.freeze({ FEATURES: 0, SAMPLE_COUNTS: 1, IS_3D: 2 });
const MAX_MEMORY_TYPES = 32;
const WORD = Object.freeze({
  API_VERSION: 0,
  VENDOR: 2,
  DEVICE: 3,
  TYPE: 4,
  MIN_SUBGROUP: 5,
  MAX_SUBGROUP: 6,
  SUBGROUP_STAGES: 7,
  SUBGROUP_OPERATIONS: 8,
  FEATURES: 9,
  TYPE_COUNT: 11,
  TYPES: 12,
  HEAPS: 76,
  FAMILY_COUNT: 108,
  FAMILIES: 109,
});
const HEAP_COUNT = 16;
const LIMIT_NAMES = Object.freeze([
  'image1D', 'image2D', 'image3D', 'imageCube', 'imageLayers', 'boundSets', 'stageSamplers',
  'stageUniformBuffers', 'stageStorageBuffers', 'stageSampledImages', 'stageStorageImages', 'stageResources',
  'dynamicUniformBuffers', 'dynamicStorageBuffers', 'uniformRange', 'storageRange', 'pushConstantBytes',
  'uniformAlignment', 'storageAlignment', 'vertexBindings', 'vertexAttributes', 'vertexStride',
  'vertexOffset', 'vertexOutputComponents', 'fragmentInputComponents', 'colorAttachments', 'sharedMemory',
  'workgroupInvocations', 'workgroupSizeX', 'workgroupSizeY', 'workgroupSizeZ', 'workgroupsX', 'workgroupsY',
  'workgroupsZ', 'anisotropy', 'timestampPeriod', 'sampleCounts', 'copyOffsetAlignment',
  'memoryAllocationSize', 'fragmentOutputs', 'allocationCount', 'imageGranularity', 'robustStorageAlignment',
  'layoutStorageBuffers', 'bufferSize',
]);
// In the order of FEATURES in vulkan-features-abi.h. vulkanMemoryModel is left out on purpose: our shaders declare the
// GLSL450 memory model, and with that feature enabled Vulkan forbids the Device scope of their atomics.
const NATIVE_FEATURES = Object.freeze([
  'robustBufferAccess', 'fullDrawIndexUint32', 'imageCubeArray', 'independentBlend', 'sampleRateShading',
  'dualSrcBlend', 'drawIndirectFirstInstance', 'depthClamp', 'depthBiasClamp', 'samplerAnisotropy',
  'textureCompressionETC2', 'textureCompressionASTC_LDR', 'textureCompressionBC',
  'vertexPipelineStoresAndAtomics', 'fragmentStoresAndAtomics', 'shaderStorageImageExtendedFormats',
  'shaderStorageImageReadWithoutFormat', 'shaderStorageImageWriteWithoutFormat', 'shaderClipDistance',
  'geometryShader', 'shaderInt16', 'storageBuffer16BitAccess', 'uniformAndStorageBuffer16BitAccess',
  'storageInputOutput16', 'storagePushConstant16', 'shaderFloat16', 'timelineSemaphore',
  'shaderSubgroupExtendedTypes', 'robustImageAccess', 'dynamicRendering',
  'shaderZeroInitializeWorkgroupMemory', 'shaderDemoteToHelperInvocation', 'subgroupSizeControl',
  'computeFullSubgroups', 'shaderIntegerDotProduct', 'maintenance4', 'robustBufferAccess2',
  'robustImageAccess2', 'depthClipEnable', 'maintenance5',
]);
const REQUIRED_FEATURES = Object.freeze([
  'robustBufferAccess', 'fullDrawIndexUint32', 'independentBlend', 'timelineSemaphore', 'dynamicRendering',
]);
const VULKAN_1_3 = (1 << 22) | (3 << 12);
const VENDORS = Object.freeze({
  0x1002: 'amd',
  0x10de: 'nvidia',
  0x8086: 'intel',
  0x13b5: 'arm',
  0x5143: 'qualcomm',
  0x106b: 'apple',
  0x10005: 'mesa',
});
// See spirvTarget(). Measured with Mesa 24.2 on Intel and in software, and with NVIDIA's own driver. RADV on AMD puts all
// of the position at the sample, and so does what is not listed, as far as we know.
const POSITION_AT_SAMPLE = Object.freeze({ intel: 'XY', nvidia: 'XY', mesa: 'XYZ' });
// Devices in order of preference. `powerPreference: 'low-power'` puts integrated GPUs first.
const HARDWARE_ORDER = Object.freeze([
  DEVICE_TYPE.DISCRETE,
  DEVICE_TYPE.INTEGRATED,
  DEVICE_TYPE.VIRTUAL,
  DEVICE_TYPE.OTHER,
]);
const LOW_POWER_ORDER = Object.freeze([
  DEVICE_TYPE.INTEGRATED,
  DEVICE_TYPE.DISCRETE,
  DEVICE_TYPE.VIRTUAL,
  DEVICE_TYPE.OTHER,
]);
const MIN_ALIGNMENT = 32; // the smallest WebGPU allows
const LARGEST_BOUND_SIZE = 2 ** 32 - 4; // shaders read bound sizes as 32-bit numbers
const WORD_BYTES = 4;
const UNIFORM_BUFFERS = 12; // per shader stage
// Vulkan counts the built-in outputs of a vertex stage as inter-stage variables: the position and the point size.
const BUILTIN_VARIABLES = 2;
const DEFAULT_VARIABLES = 16; // of WebGPU

function check(native, result) {
  if (result) throw new DriverError(DRIVER_ERROR.INTERNAL, `Vulkan: ${native.error()} failed with ${result}`);
}

function readAdapter(native, index) {
  const words = new Uint32Array(ADAPTER_WORDS);
  const limits = new Float64Array(LIMIT_COUNT);
  const name = new Uint8Array(NAME_BYTES);
  check(native, native.adapter(index, words, limits, name, NAME_BYTES));
  const featureWords = words.slice(WORD.FEATURES, WORD.FEATURES + FEATURE_WORDS);
  const families = Array.from({ length: words[WORD.FAMILY_COUNT] }, (_, i) =>
    ({ flags: words[WORD.FAMILIES + i * 2], timestampBits: words[WORD.FAMILIES + i * 2 + 1] }));
  const wanted = QUEUE_FLAG.GRAPHICS | QUEUE_FLAG.COMPUTE;
  const queueFamily = families.findIndex(({ flags }) => (flags & wanted) === wanted);
  return {
    index,
    apiVersion: words[WORD.API_VERSION],
    vendorID: words[WORD.VENDOR],
    deviceID: words[WORD.DEVICE],
    type: words[WORD.TYPE],
    subgroupMinSize: words[WORD.MIN_SUBGROUP],
    subgroupMaxSize: words[WORD.MAX_SUBGROUP],
    subgroups: { stages: words[WORD.SUBGROUP_STAGES], operations: words[WORD.SUBGROUP_OPERATIONS] },
    name: new TextDecoder().decode(name.subarray(0, name.indexOf(0))),
    featureWords,
    features: new Set(NATIVE_FEATURES.filter((_, bit) => (featureWords[bit >>> 5] >>> (bit & 31)) & 1)),
    types: Array.from({ length: Math.min(words[WORD.TYPE_COUNT], MAX_MEMORY_TYPES) }, (_, i) => ({
      flags: words[WORD.TYPES + i * 2],
      heap: words[WORD.TYPES + i * 2 + 1],
    })),
    heaps: Array.from({ length: HEAP_COUNT }, (_, i) => wide(words, WORD.HEAPS + i * 2)),
    queueFamily,
    timestampBits: families[queueFamily]?.timestampBits ?? 0,
    native: Object.fromEntries(LIMIT_NAMES.map((limit, i) => [limit, limits[i]])),
    timestampPeriod: limits[LIMIT_NAMES.indexOf('timestampPeriod')],
  };
}

const isUsable = adapter =>
  adapter.apiVersion >= VULKAN_1_3 &&
  adapter.queueFamily >= 0 &&
  REQUIRED_FEATURES.every(name => adapter.features.has(name));

function selectAdapter(native, adapterType, powerPreference) {
  const adapters = Array.from({ length: native.adapter_count() }, (_, i) => readAdapter(native, i)).filter(isUsable);
  if (adapterType === 'software') return adapters.find(({ type }) => type === DEVICE_TYPE.CPU) ?? null;
  const order = powerPreference === 'low-power' ? LOW_POWER_ORDER : HARDWARE_ORDER;
  const rank = ({ type }) => order.indexOf(type);
  return adapters.filter(adapter => rank(adapter) >= 0).sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/**
 * Whether the device keeps every access inside the bound range of a storage buffer, so that shaders need no checks of
 * their own. Binding sizes are multiples of 4, so with a larger alignment the checked range could end past the binding.
 */
function boundsStorageBuffers({ features, native: { robustStorageAlignment: alignment } }) {
  return features.has('robustBufferAccess2') && alignment > 0 && alignment <= WORD_BYTES;
}

const wholeWords = bytes => Math.floor(bytes / WORD_BYTES) * WORD_BYTES;

/**
 * WebGPU limits. Where a device could do more than WebGPU's default, only sizes that need no other support are
 * raised.
 */
function webgpuLimits({ native: vk }) {
  const maxBufferSize = wholeWords(Math.min(vk.memoryAllocationSize, vk.bufferSize));
  // Vulkan also limits the storage buffers of a whole pipeline layout, which a vertex and a fragment stage share.
  const storageBuffers = Math.min(vk.stageStorageBuffers, Math.floor(vk.layoutStorageBuffers / 2), 16);
  const storageTextures = Math.min(vk.stageStorageImages, 8);
  const variables = Math.floor(Math.min(vk.vertexOutputComponents, vk.fragmentInputComponents) / 4) - BUILTIN_VARIABLES;
  const workgroups = Math.min(vk.workgroupsX, vk.workgroupsY, vk.workgroupsZ, 65535);
  return {
    maxTextureDimension1D: Math.min(vk.image1D, 16384),
    maxTextureDimension2D: Math.min(vk.image2D, vk.imageCube, 16384),
    maxTextureDimension3D: Math.min(vk.image3D, 16384),
    maxTextureArrayLayers: Math.min(vk.imageLayers, 2048),
    maxBindGroups: 4,
    maxBindGroupsPlusVertexBuffers: 24,
    maxBindingsPerBindGroup: 1000,
    maxDynamicUniformBuffersPerPipelineLayout: Math.min(vk.dynamicUniformBuffers, UNIFORM_BUFFERS),
    maxDynamicStorageBuffersPerPipelineLayout: Math.min(vk.dynamicStorageBuffers, storageBuffers),
    maxSampledTexturesPerShaderStage: 16,
    maxSamplersPerShaderStage: 16,
    maxStorageBuffersPerShaderStage: storageBuffers,
    maxStorageBuffersInVertexStage: storageBuffers,
    maxStorageBuffersInFragmentStage: storageBuffers,
    maxStorageTexturesPerShaderStage: storageTextures,
    maxStorageTexturesInVertexStage: storageTextures,
    maxStorageTexturesInFragmentStage: storageTextures,
    maxUniformBuffersPerShaderStage: UNIFORM_BUFFERS,
    maxUniformBufferBindingSize: wholeWords(Math.min(vk.uniformRange, maxBufferSize, LARGEST_BOUND_SIZE)),
    maxStorageBufferBindingSize: wholeWords(Math.min(vk.storageRange, maxBufferSize, LARGEST_BOUND_SIZE)),
    minUniformBufferOffsetAlignment: Math.max(vk.uniformAlignment, MIN_ALIGNMENT),
    minStorageBufferOffsetAlignment: Math.max(vk.storageAlignment, MIN_ALIGNMENT),
    maxVertexBuffers: 8,
    maxBufferSize,
    maxVertexAttributes: Math.min(vk.vertexAttributes, 32),
    // A buffer with stride 0 allows attributes at every offset below this limit.
    maxVertexBufferArrayStride: wholeWords(Math.min(vk.vertexStride, vk.vertexOffset + 1)),
    maxInterStageShaderVariables: Math.max(variables, DEFAULT_VARIABLES),
    maxColorAttachments: Math.min(vk.colorAttachments, 8),
    maxColorAttachmentBytesPerSample: 128,
    maxComputeWorkgroupStorageSize: Math.min(vk.sharedMemory, 65536),
    maxComputeInvocationsPerWorkgroup: Math.min(vk.workgroupInvocations, 1024),
    maxComputeWorkgroupSizeX: Math.min(vk.workgroupSizeX, 1024),
    maxComputeWorkgroupSizeY: Math.min(vk.workgroupSizeY, 1024),
    maxComputeWorkgroupSizeZ: Math.min(vk.workgroupSizeZ, 1024),
    maxComputeWorkgroupsPerDimension: workgroups,
    maxImmediateSize: 64,
  };
}

function describe(adapter, adapterType) {
  const { name, vendorID, deviceID, subgroupMinSize, subgroupMaxSize } = adapter;
  return Object.freeze({
    backend: 'vulkan',
    adapterType,
    vendor: VENDORS[vendorID] ?? '',
    architecture: '',
    device: name,
    description: name,
    vendorID,
    deviceID,
    subgroupMinSize,
    subgroupMaxSize,
  });
}

/** The host module entry of DRIVER.md. Returns null when Vulkan has no matching GPU. */
function openAdapter({ abiPath = process.env.DOE_JS_VULKAN_NODE_ABI, adapterType = 'hardware', powerPreference } = {}) {
  if (!abiPath?.startsWith('/')) {
    throw new TypeError('Supply abiPath or set DOE_JS_VULKAN_NODE_ABI to an absolute path');
  }
  const native = createRequire(import.meta.url)(abiPath).openTransport();
  if (!native) return null;
  try {
    const adapter = selectAdapter(native, adapterType, powerPreference);
    if (!adapter) {
      native.close();
      return null;
    }
    const formatWords = new Uint32Array(FORMAT_WORDS);
    const query = format => {
      check(native, native.format(adapter.index, format, formatWords));
      return {
        features: formatWords[FORMAT_WORD.FEATURES],
        sampleCounts: formatWords[FORMAT_WORD.SAMPLE_COUNTS],
        is3D: formatWords[FORMAT_WORD.IS_3D] === 1,
      };
    };
    adapter.formats = selectFormats((format, features) => (query(format).features & features) === features);
    const features = webgpuFeatures(adapter, name => query(adapter.formats[name]));
    return {
      info: describe(adapter, adapterType),
      features,
      limits: webgpuLimits(adapter),
      openDevice({ onLost }) {
        // Everything the driver knows how to use is enabled. The frontend decides what an app may use.
        check(native, native.device(adapter.index, adapter.queueFamily, adapter.featureWords));
        const wgslTarget = spirvTarget({ boundsBuffers: boundsStorageBuffers(adapter),
          positionAtSample: POSITION_AT_SAMPLE[VENDORS[adapter.vendorID]] });
        return new VulkanDriver(native, adapter, { onLost, wgslTarget });
      },
      close: () => native.close(),
    };
  } catch (error) {
    native.close();
    throw error;
  }
}

export { openAdapter };
