// Opens the D3D12 addon and describes the GPU. This is the host module of DRIVER.md for Node and Bun.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { D3D12Compiler } from './d3d12-compiler.js';
import { D3D12Driver } from './d3d12-driver.js';
import { FEATURE, PROVEN, supportedFeatures } from './d3d12-features.js';

const DXC_FILE = 'dxcompiler.dll';
const PREFERENCE = Object.freeze({ HIGH_PERFORMANCE: 2, WARP: 3 });
const INFO_WORDS = 12, NAME_BYTES = 256;
const INFO = Object.freeze({ vendor: 0, device: 1, flags: 4, driver: 7, featureLevel: 11 });
const SOFTWARE_FLAG = 2;
const OPTIONS_WORDS = 15, OPTIONS1_WORDS = 6, BINDING_TIER = 4;
const SMALLEST_BINDING_TIER = 2; // the first one with room for 16 storage buffers and four storage textures in each stage
// The largest resource Direct3D 12 describes (D3D12_REQ_RESOURCE_SIZE_IN_MEGABYTES_EXPRESSION_C_TERM), and what a raw view
// of a buffer can address on every device.
const LARGEST_BUFFER = 2 ** 31;
const SHADER_MODEL_6 = 0x60;
const VENDORS = Object.freeze({ 0x1002: 'amd', 0x10de: 'nvidia', 0x8086: 'intel', 0x1414: 'microsoft', 0x5143: 'qualcomm' });
const DEFAULT_SUBGROUPS = Object.freeze({ min: 4, max: 128 }); // the range WebGPU assumes when nothing is known

// The WebGPU defaults, except where Direct3D 12 guarantees more on every device this driver accepts.
const LIMITS = Object.freeze({
  maxTextureDimension1D: 16384, maxTextureDimension2D: 16384, maxTextureDimension3D: 2048, maxTextureArrayLayers: 2048,
  maxBindGroups: 4, maxBindGroupsPlusVertexBuffers: 24, maxBindingsPerBindGroup: 1000,
  maxDynamicUniformBuffersPerPipelineLayout: 12, maxDynamicStorageBuffersPerPipelineLayout: 16,
  maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 16,
  maxStorageBuffersPerShaderStage: 16, maxStorageBuffersInVertexStage: 16, maxStorageBuffersInFragmentStage: 16,
  maxStorageTexturesPerShaderStage: 4, maxStorageTexturesInVertexStage: 4, maxStorageTexturesInFragmentStage: 4,
  maxUniformBuffersPerShaderStage: 12, maxUniformBufferBindingSize: 65536, maxStorageBufferBindingSize: LARGEST_BUFFER,
  minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 32,
  maxVertexBuffers: 8, maxBufferSize: LARGEST_BUFFER, maxVertexAttributes: 16, maxVertexBufferArrayStride: 2048,
  maxInterStageShaderVariables: 16, maxColorAttachments: 8, maxColorAttachmentBytesPerSample: 128,
  maxComputeWorkgroupStorageSize: 32768, maxComputeInvocationsPerWorkgroup: 1024, maxComputeWorkgroupSizeX: 1024,
  maxComputeWorkgroupSizeY: 1024, maxComputeWorkgroupSizeZ: 64, maxComputeWorkgroupsPerDimension: 65535, maxImmediateSize: 64,
});

/** The first adapter of the wanted kind, or null. */
function findAdapter(native, isSoftware) {
  for (let index = 0; ; index++) {
    const handle = native.adapter(index, isSoftware ? PREFERENCE.WARP : PREFERENCE.HIGH_PERFORMANCE);
    if (!handle) return null;
    const words = new Uint32Array(INFO_WORDS), name = new Uint8Array(NAME_BYTES);
    if (native.adapter_info(handle, words, name, NAME_BYTES)) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
    const isWanted = isSoftware || !(words[INFO.flags] & SOFTWARE_FLAG);
    if (isWanted && words[INFO.featureLevel]) return { handle, words, description: new TextDecoder().decode(name.subarray(0, name.indexOf(0))) };
    native.release(handle);
  }
}

/** What the device has, or null when it lacks something every pipeline needs. */
function inspect(native, device) {
  const model = Uint32Array.of(SHADER_MODEL_6), options = new Uint32Array(OPTIONS_WORDS), waves = new Uint32Array(OPTIONS1_WORDS);
  if (native.feature(device, FEATURE.SHADER_MODEL, model, 1) || model[0] < SHADER_MODEL_6) return null;
  if (native.feature(device, FEATURE.OPTIONS, options, OPTIONS_WORDS) || options[BINDING_TIER] < SMALLEST_BINDING_TIER) return null;
  const hasWaves = native.feature(device, FEATURE.OPTIONS1, waves, OPTIONS1_WORDS) === 0 && waves[0] !== 0;
  return hasWaves ? { min: waves[1], max: waves[2] } : DEFAULT_SUBGROUPS;
}

/** The limits of a device: `LIMITS`, with buffers no larger than the addresses it has for one. */
function limitsOf(native, device) {
  const bits = new Uint32Array(2); // for each resource, and for each process
  if (native.feature(device, FEATURE.ADDRESS_BITS, bits, bits.length)) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
  const maxBufferSize = Math.min(LARGEST_BUFFER, 2 ** Math.min(...bits));
  return Object.freeze({ ...LIMITS, maxBufferSize, maxStorageBufferBindingSize: maxBufferSize });
}

function describe(native, { words, description }, adapterType, subgroups) {
  const hex = (word) => `0x${word.toString(16).padStart(4, '0')}`;
  return Object.freeze({ backend: 'd3d12', adapterType, vendor: VENDORS[words[INFO.vendor]] ?? hex(words[INFO.vendor]), architecture: '',
    device: hex(words[INFO.device]), description, driverVersion: [...words.subarray(INFO.driver, INFO.driver + 4)].join('.'),
    subgroupMinSize: subgroups.min, subgroupMaxSize: subgroups.max });
}

/** Build the adapter from an opened transport. Tests pass their own. */
function createAdapter(native, { adapterType = 'hardware', dxcPath, isDebug = false }) {
  if (isDebug && native.debug()) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
  const found = findAdapter(native, adapterType === 'software');
  if (!found) return null;
  const device = native.device(found.handle), subgroups = device ? inspect(native, device) : null;
  if (!subgroups) return null;
  const compiler = new D3D12Compiler(native, dxcPath), info = describe(native, found, adapterType, subgroups);
  const adapter = {
    shaderStore: null,
    info,
    features: supportedFeatures(native, device, PROVEN, info),
    limits: limitsOf(native, device),
    openDevice: ({ features, onLost }) =>
      new D3D12Driver(native, device, { features, onLost, compiler, shaderStore: adapter.shaderStore }),
    close: () => native.close(),
  };
  return adapter;
}

/** An explicit path is used or refused. Without one, DXC is beside the addon, as it is beside the C library. */
function findDXC(abiPath, dxcPath = process.env.DOE_JS_DXC_DLL) {
  const path = dxcPath || join(dirname(abiPath), DXC_FILE);
  if (!isAbsolute(path) || !existsSync(path)) {
    throw Object.assign(new Error(`${DXC_FILE} must be an existing absolute path: ${path}. Put it beside the addon or set DOE_JS_DXC_DLL.`),
      { code: 'DOE_JS_LIBRARY_MISSING' });
  }
  return path;
}

/** The host module entry of DRIVER.md. Returns null when Windows has no matching adapter. */
function openAdapter({ abiPath = process.env.DOE_JS_D3D12_NODE_ABI, dxcPath, adapterType = 'hardware', isDebug } = {}) {
  if (process.platform !== 'win32' || !['hardware', 'software'].includes(adapterType)) return null;
  if (!abiPath || !isAbsolute(abiPath)) throw new TypeError('Supply abiPath or set DOE_JS_D3D12_NODE_ABI to an absolute path');
  const compiler = findDXC(abiPath, dxcPath);
  const native = createRequire(import.meta.url)(abiPath).openTransport();
  try {
    const adapter = createAdapter(native, { adapterType, dxcPath: compiler, isDebug });
    if (!adapter) native.close();
    return adapter;
  } catch (error) {
    native.close();
    throw error;
  }
}

export { createAdapter, findDXC, openAdapter };
