// Doe JS entry: explicit raw devices, and a GPU object that picks this machine's backend.
import { createGPU as createAdapterGPU, GPUAdapterInfo } from './provider-adapter.js';
import { GPUDevice } from './buffer-device.js';
import {
  GPUDeviceLostInfo, GPUError, GPUInternalError, GPUOutOfMemoryError, GPUUncapturedErrorEvent, GPUValidationError,
} from './device-errors.js';
import * as shared from './gpu-adapter.js';
import { GPUBindGroup } from './gpu-bind-group.js';
import { GPUBuffer } from './gpu-buffer.js';
import { GPUComputePassEncoder } from './gpu-compute-pass.js';
import * as sharedDevice from './gpu-device.js';
import { GPUCommandBuffer, GPUCommandEncoder } from './gpu-encoder.js';
import * as sharedErrors from './gpu-errors.js';
import { GPUBindGroupLayout, GPUPipelineLayout } from './gpu-layouts.js';
import { GPUSupportedFeatures, GPUSupportedLimits, WGSLLanguageFeatures } from './gpu-limits.js';
import { readState } from './gpu-object.js';
import { GPUComputePipeline, GPURenderPipeline } from './gpu-pipeline.js';
import { GPUQuerySet } from './gpu-query.js';
import { GPUQueue, submitRecorded } from './gpu-queue.js';
import { GPURenderBundle, GPURenderBundleEncoder } from './gpu-render-bundle.js';
import { GPURenderPassEncoder } from './gpu-render-pass.js';
import { GPUSampler } from './gpu-sampler.js';
import { GPUCompilationInfo, GPUCompilationMessage, GPUShaderModule } from './gpu-shader.js';
import { GPUTexture, GPUTextureView } from './gpu-texture.js';
import { currentHost, hostLibrary, hostModule, platformBackend, resolveHostLibrary } from './host-library.js';
import { WGSLError } from './wgsl-error.js';
import { parseWGSL } from './wgsl-syntax.js';
import { WGSL_LANGUAGE_FEATURES, validateWGSL } from './wgsl.js';

const BACKENDS = Object.freeze(['metal', 'vulkan', 'd3d12']);
const ADAPTER_TYPES = Object.freeze(['hardware', 'software']);
// Metal exposes no CPU device, so a fallback adapter cannot exist there.
const SOFTWARE_BACKENDS = Object.freeze(['vulkan', 'd3d12']);
const PREFERRED_CANVAS_FORMAT = 'bgra8unorm';
// `navigator.gpu.wgslLanguageFeatures` is one object for the life of the GPU.
const languageFeatures = Object.freeze(new Set(WGSL_LANGUAGE_FEATURES));

/** The host module that opens `backend` on this JavaScript host. */
async function loadHostModule(backend) {
  return import(`./${hostModule(backend)}`);
}

/** Open a device on an explicitly selected backend; `options` go to its host module. */
async function requestRawDevice(options) {
  if (!options || !BACKENDS.includes(options.backend)) {
    throw new TypeError('Select a Doe JS backend: metal, vulkan, or d3d12');
  }
  const host = await loadHostModule(options.backend);
  return host.requestRawDevice({ ...options, abiPath: resolveHostLibrary(options) });
}

/** Adapter discovery on an explicitly selected backend and adapter type. */
function createGPU(options) {
  if (BACKENDS.includes(options?.backend)) hostModule(options.backend);
  return createAdapterGPU(options);
}

/**
 * Settle the backend, adapter type and library once, from the options, then the
 * environment, then this machine. Throws when any of them cannot be used.
 */
function resolveHost(options = {}) {
  const backend = options.backend ?? (process.env.DOE_JS_BACKEND || platformBackend());
  if (!BACKENDS.includes(backend)) {
    throw new TypeError(`Doe JS backend must be one of ${BACKENDS.join(', ')}; got ${JSON.stringify(backend)}`);
  }
  const adapterType = options.adapterType ?? (process.env.DOE_JS_ADAPTER_TYPE || 'hardware');
  if (!ADAPTER_TYPES.includes(adapterType)) {
    throw new TypeError(`Doe JS adapterType must be one of ${ADAPTER_TYPES.join(', ')}; got ${JSON.stringify(adapterType)}`);
  }
  if (adapterType === 'software' && !SOFTWARE_BACKENDS.includes(backend)) {
    throw new TypeError(`Doe JS has no software adapter on ${backend}`);
  }
  const host = currentHost();
  hostModule(backend, host);
  return Object.freeze({ backend, adapterType, host, isShared: hostLibrary(backend, host).contract === true, libraryPath: resolveHostLibrary({ backend, host, abiPath: options.abiPath }) });
}

/**
 * The first frontend's GPU, for host modules that do not follow the driver contract yet.
 * Hardware adapters unless the host or the request asks for software.
 */
class GPU {
  #host;
  #adapters = new Map();

  constructor(host) {
    this.#host = host;
  }

  get wgslLanguageFeatures() {
    return languageFeatures;
  }

  getPreferredCanvasFormat() {
    return PREFERRED_CANVAS_FORMAT;
  }

  async requestAdapter(options) {
    const adapterType = options?.forceFallbackAdapter ? 'software' : this.#host.adapterType;
    if (adapterType === 'software' && !SOFTWARE_BACKENDS.includes(this.#host.backend)) return null;
    return this.#source(adapterType).requestAdapter(options);
  }

  #source(adapterType) {
    let source = this.#adapters.get(adapterType);
    if (!source) {
      source = createGPU({ backend: this.#host.backend, adapterType, abiPath: this.#host.libraryPath });
      this.#adapters.set(adapterType, source);
    }
    return source;
  }
}

/** A GPU for this machine. Options: backend, adapterType ("hardware" or "software") and abiPath. */
function createHostGPU(options) {
  const host = resolveHost(options);
  if (!host.isShared) return new GPU(host);
  return shared.createGPUObject(async ({ forceFallbackAdapter, powerPreference }) => {
    const { openAdapter } = await loadHostModule(host.backend);
    return openAdapter({ abiPath: host.libraryPath, powerPreference, adapterType: forceFallbackAdapter ? 'software' : host.adapterType });
  }, languageFeatures);
}

/** Check WGSL without a device, in the package's preflight result shape. */
function preflightShaderSource(code) {
  let stage = 'parser';
  try {
    parseWGSL(code);
    stage = 'sema';
    validateWGSL(code);
    return { ok: true, stage: '', kind: '', message: '', reasons: [] };
  } catch (error) {
    if (!(error instanceof WGSLError)) throw error;
    const { code: kind, message, line, column } = error;
    return { ok: false, stage, kind, message, reasons: [message], line, column };
  }
}

const firstInterfaces = Object.freeze({
  GPU, GPUAdapterInfo, GPUDevice, GPUDeviceLostInfo, GPUError, GPUInternalError, GPUOutOfMemoryError,
  GPUUncapturedErrorEvent, GPUValidationError,
});
const sharedInterfaces = Object.freeze({
  GPU: shared.GPU, GPUAdapter: shared.GPUAdapter, GPUAdapterInfo: shared.GPUAdapterInfo, GPUBindGroup, GPUBindGroupLayout,
  GPUBuffer, GPUCommandBuffer, GPUCommandEncoder, GPUCompilationInfo, GPUCompilationMessage, GPUComputePassEncoder,
  GPUComputePipeline, GPUDevice: sharedDevice.GPUDevice, GPUDeviceLostInfo: sharedErrors.GPUDeviceLostInfo,
  GPUError: sharedErrors.GPUError, GPUInternalError: sharedErrors.GPUInternalError,
  GPUOutOfMemoryError: sharedErrors.GPUOutOfMemoryError, GPUPipelineError: sharedErrors.GPUPipelineError, GPUPipelineLayout,
  GPUQuerySet, GPUQueue, GPURenderBundle, GPURenderBundleEncoder, GPURenderPassEncoder, GPURenderPipeline, GPUSampler,
  GPUShaderModule, GPUSupportedFeatures, GPUSupportedLimits, GPUTexture, GPUTextureView,
  GPUUncapturedErrorEvent: sharedErrors.GPUUncapturedErrorEvent, GPUValidationError: sharedErrors.GPUValidationError,
  WGSLLanguageFeatures,
});

/** The interface objects WebGPU code expects as globals, for a host that resolveHost() returned. */
function hostInterfaces({ isShared }) {
  return isShared ? sharedInterfaces : firstInterfaces;
}

/** Whether `value` is a device this engine opened. */
function isDevice(value) {
  return value instanceof GPUDevice || value instanceof sharedDevice.GPUDevice;
}

/** Whether a device is lost, known here before its `lost` promise settles. */
function isLost(device) {
  return readState(device.queue)?.device.isLost === true;
}

/**
 * Whether a WebGPU object of the shared frontend is invalid. WebGPU shows this
 * only through the errors a later use reports; recording has to know at once.
 */
function isInvalid(object) {
  const state = readState(object);
  // An encoder's recorder keeps its first problem until finish() reports it.
  return state !== undefined && (state.valid === false || (state.recorder?.problem ?? state.problem ?? null) !== null);
}

export { createGPU, createHostGPU, hostInterfaces, isDevice, isInvalid, isLost, preflightShaderSource, requestRawDevice, resolveHost, submitRecorded };
