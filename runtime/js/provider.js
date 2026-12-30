// Doe JS entry: a GPU object that picks this machine's backend, and what a host package needs around it.
import * as adapters from './gpu-adapter.js';
import { GPUBindGroup, releaseBindGroup } from './gpu-bind-group.js';
import { GPUBuffer } from './gpu-buffer.js';
import { GPUComputePassEncoder } from './gpu-compute-pass.js';
import { GPUDevice } from './gpu-device.js';
import { GPUCommandBuffer, GPUCommandEncoder } from './gpu-encoder.js';
import {
  GPUDeviceLostInfo, GPUError, GPUInternalError, GPUOutOfMemoryError, GPUPipelineError, GPUUncapturedErrorEvent,
  GPUValidationError,
} from './gpu-errors.js';
import { GPUBindGroupLayout, GPUPipelineLayout } from './gpu-layouts.js';
import { GPUSupportedFeatures, GPUSupportedLimits, WGSLLanguageFeatures } from './gpu-limits.js';
import { readState } from './gpu-object.js';
import { GPUComputePipeline, GPURenderPipeline } from './gpu-pipeline.js';
import { GPUQuerySet } from './gpu-query.js';
import { GPUQueue, canRecordCommands, recordCommands, submitRecorded } from './gpu-queue.js';
import { GPURenderBundle, GPURenderBundleEncoder } from './gpu-render-bundle.js';
import { GPURenderPassEncoder } from './gpu-render-pass.js';
import { GPUSampler } from './gpu-sampler.js';
import { GPUCompilationInfo, GPUCompilationMessage, GPUShaderModule } from './gpu-shader.js';
import { GPUExternalTexture, GPUTexture, GPUTextureView } from './gpu-texture.js';
import { BACKENDS, currentHost, hostBackend, platformBackend, resolveHostLibrary } from './host-library.js';
import './shader-store-identity.js'; // notes now which files this process runs
import { checkWGSL } from './wgsl-check.js';
import { WGSLError } from './wgsl-error.js';
import { LANGUAGE_FEATURES } from './wgsl-names.js';
import { parseWGSL } from './wgsl-syntax.js';

const ADAPTER_TYPES = Object.freeze(['hardware', 'software']);
// Metal exposes no CPU device, so a fallback adapter cannot exist there.
const SOFTWARE_BACKENDS = Object.freeze(['vulkan', 'd3d12']);
// `navigator.gpu.wgslLanguageFeatures` is one object for the life of the GPU.
const languageFeatures = Object.freeze(new Set(LANGUAGE_FEATURES));

/**
 * Settle the backend, adapter type and library once, from the options, then the
 * environment, then this machine. Throws when any of them cannot be used.
 */
function resolveHost(options = {}) {
  const backend = options.backend ?? (process.env.DOE_JS_BACKEND || platformBackend());
  if (!Object.hasOwn(BACKENDS, backend)) {
    throw new TypeError(
      `Doe JS backend must be one of ${Object.keys(BACKENDS).join(', ')}; got ${JSON.stringify(backend)}`
    );
  }
  const adapterType = options.adapterType ?? (process.env.DOE_JS_ADAPTER_TYPE || 'hardware');
  if (!ADAPTER_TYPES.includes(adapterType)) {
    throw new TypeError(
      `Doe JS adapterType must be one of ${ADAPTER_TYPES.join(', ')}; got ${JSON.stringify(adapterType)}`
    );
  }
  if (adapterType === 'software' && !SOFTWARE_BACKENDS.includes(backend)) {
    throw new TypeError(`Doe JS has no software adapter on ${backend}`);
  }
  const host = currentHost();
  const { module } = hostBackend(backend, host);
  return Object.freeze({
    backend,
    adapterType,
    host,
    module,
    libraryPath: resolveHostLibrary(backend, options.abiPath),
  });
}

/** The shader cache on disk, or null. A program that switched it off does not load it either. */
async function openStore() {
  if (process.env.DOE_SHADER_CACHE_DIR === '') return null;
  const { openShaderStore } = await import('./shader-store.js');
  return openShaderStore();
}

/**
 * A GPU for this machine. Options: backend, adapterType ("hardware" or "software") and abiPath. `wgslCompiler` is a compiler
 * of compiler-worker.js for the devices of this GPU, on Direct3D 12 only. The caller closes it after them.
 */
function createGPU(options) {
  const { backend, module, libraryPath, adapterType } = resolveHost(options);
  const wgslCompiler = options?.wgslCompiler ?? undefined; // null means none too
  if (wgslCompiler && backend !== 'd3d12') throw new TypeError(`Doe JS has no compiler in a thread on ${backend}`);
  return adapters.createGPUObject(async ({ forceFallbackAdapter, powerPreference }) => {
    const { openAdapter } = await import(`./${module}`);
    const adapter = await openAdapter({
      abiPath: libraryPath,
      powerPreference,
      adapterType: forceFallbackAdapter ? 'software' : adapterType,
    });
    if (adapter) Object.assign(adapter, { shaderStore: await openStore(), wgslCompiler });
    return adapter;
  }, languageFeatures);
}

/** Check WGSL without a device, in the package's preflight result shape. */
function preflightShaderSource(code) {
  let stage = 'parser';
  try {
    parseWGSL(code);
    stage = 'sema';
    checkWGSL(code);
    return { ok: true, stage: '', kind: '', message: '', reasons: [] };
  } catch (error) {
    if (!(error instanceof WGSLError)) throw error;
    const { code: kind, message, line, column } = error;
    return { ok: false, stage, kind, message, reasons: [message], line, column };
  }
}

/** The interface objects WebGPU code expects as globals. */
const interfaces = Object.freeze({
  GPU: adapters.GPU, GPUAdapter: adapters.GPUAdapter, GPUAdapterInfo: adapters.GPUAdapterInfo, GPUBindGroup,
  GPUBindGroupLayout, GPUBuffer, GPUCommandBuffer, GPUCommandEncoder, GPUCompilationInfo, GPUCompilationMessage,
  GPUComputePassEncoder, GPUComputePipeline, GPUDevice, GPUDeviceLostInfo, GPUError, GPUExternalTexture,
  GPUInternalError, GPUOutOfMemoryError, GPUPipelineError, GPUPipelineLayout, GPUQuerySet, GPUQueue, GPURenderBundle,
  GPURenderBundleEncoder, GPURenderPassEncoder, GPURenderPipeline, GPUSampler, GPUShaderModule, GPUSupportedFeatures,
  GPUSupportedLimits, GPUTexture, GPUTextureView, GPUUncapturedErrorEvent, GPUValidationError, WGSLLanguageFeatures,
});

const { releaseAdapter } = adapters;

/** Whether `value` is a device this engine opened. */
function isDevice(value) {
  return value instanceof GPUDevice;
}

/** Whether a device is lost, known here before its `lost` promise settles. */
function isLost(device) {
  return readState(device.queue)?.device.isLost === true;
}

/**
 * Whether a WebGPU object is invalid. WebGPU shows this
 * only through the errors a later use reports; recording has to know at once.
 */
function isInvalid(object) {
  const state = readState(object);
  // An encoder's recorder keeps its first problem until finish() reports it.
  return state !== undefined && (state.valid === false || (state.recorder?.problem ?? state.problem ?? null) !== null);
}

export {
  canRecordCommands, createGPU, interfaces, isDevice, isInvalid, isLost, preflightShaderSource, recordCommands,
  releaseAdapter, releaseBindGroup, resolveHost, submitRecorded,
};
