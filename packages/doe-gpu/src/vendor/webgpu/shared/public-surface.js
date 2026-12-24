import { libraryFlavor } from '../library-flavor.js';
import { globals as constants } from '../webgpu-constants.js';

const isReplaceable = (owner, name) => {
  const property = Object.getOwnPropertyDescriptor(owner, name);
  return property ? property.configurable : Object.isExtensible(owner);
};

// The interface objects both runtimes have.
const INTERFACES = Object.freeze([
  'GPU', 'GPUAdapter', 'GPUAdapterInfo', 'GPUBindGroup', 'GPUBindGroupLayout', 'GPUBuffer', 'GPUCommandBuffer',
  'GPUCommandEncoder', 'GPUCompilationInfo', 'GPUCompilationMessage', 'GPUComputePassEncoder', 'GPUComputePipeline',
  'GPUDevice', 'GPUDeviceLostInfo', 'GPUError', 'GPUExternalTexture', 'GPUInternalError', 'GPUOutOfMemoryError',
  'GPUPipelineError', 'GPUPipelineLayout', 'GPUQuerySet', 'GPUQueue', 'GPURenderBundle', 'GPURenderBundleEncoder',
  'GPURenderPassEncoder', 'GPURenderPipeline', 'GPUSampler', 'GPUShaderModule', 'GPUTexture', 'GPUTextureView',
  'GPUUncapturedErrorEvent', 'GPUValidationError',
]);

/**
 * The package's `globals`, for Object.assign(globalThis, globals) as with the `webgpu` package: the constants, and
 * the interface objects, which `interfaces` gives when they are read.
 */
function globalsWithInterfaces(interfaces) {
  const globals = { ...constants };
  for (const name of INTERFACES) {
    Object.defineProperty(globals, name, { get: () => interfaces()[name], enumerable: true, configurable: true });
  }
  return globals;
}

/** Install `globals` and `navigator.gpu` on `target`. What is there already stays, unless `replace` is set. */
function setupGlobalsOnTarget(target, gpu, globals, { replace = false } = {}) {
  const properties = Object.entries(globals).map(([name, value]) => ({ owner: target, name, value }));
  properties.push(typeof target.navigator === 'undefined'
    ? { owner: target, name: 'navigator', value: { gpu } }
    : { owner: target.navigator, name: 'gpu', value: gpu });
  const installed = properties.filter(({ owner, name }) => replace || (owner[name] ?? undefined) === undefined);
  // Checked first, so that a refusal leaves no mixture of two implementations.
  const fixed = installed.find(({ owner, name }) => !isReplaceable(owner, name));
  if (fixed) {
    throw Object.assign(new Error(`doe-gpu: setupGlobals() cannot define "${fixed.name}"; the host does not allow it.`),
      { code: 'DOE_GLOBAL_CONFLICT' });
  }
  for (const { owner, name, value } of installed) {
    Object.defineProperty(owner, name, { value, writable: true, configurable: true, enumerable: false });
  }
  return gpu;
}

async function requestAdapterFromCreate(create, adapterOptions = undefined, createArgs = null) {
  const gpu = create(createArgs);
  return gpu.requestAdapter(adapterOptions);
}

async function requestDeviceFromRequestAdapter(requestAdapter, options = {}) {
  const createArgs = options?.createArgs ?? null;
  const adapter = await requestAdapter(options?.adapterOptions, createArgs);
  if (!adapter) {
    const detail = options?.adapterOptions?.forceFallbackAdapter
      ? 'No fallback adapter is available. Omit forceFallbackAdapter to request the default adapter.'
      : 'No GPU adapter matches the request. Check GPU access and the requested adapter options.';
    throw new Error(`doe-gpu: ${detail}`);
  }
  return adapter.requestDevice(options?.deviceDescriptor);
}

function buildProviderInfo({
  moduleName = 'doe-gpu',
  loaded,
  loadError,
  defaultCreateArgs = [],
  doeNative,
  libraryFlavor,
  doeLibraryPath,
  buildMetadataSource,
  buildMetadataPath,
  leanVerifiedBuild,
  proofArtifactSha256,
  buildIdentity = null,
  nativeFastPaths = null,
}) {
  return {
    module: moduleName,
    loaded,
    loadError,
    defaultCreateArgs,
    doeNative,
    libraryFlavor,
    doeLibraryPath,
    buildMetadataSource,
    buildMetadataPath,
    leanVerifiedBuild,
    proofArtifactSha256,
    buildIdentity,
    nativeFastPaths,
  };
}

export {
  globalsWithInterfaces,
  setupGlobalsOnTarget,
  requestAdapterFromCreate,
  requestDeviceFromRequestAdapter,
  buildProviderInfo,
  libraryFlavor,
};
