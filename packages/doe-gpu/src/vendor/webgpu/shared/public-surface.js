import { libraryFlavor } from '../platform-package.js';

function setupGlobalsOnTarget(target, gpu, globals) {
  for (const [name, value] of Object.entries(globals)) {
    if (target[name] === undefined) {
      Object.defineProperty(target, name, {
        value,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }
  if (typeof target.navigator === 'undefined') {
    Object.defineProperty(target, 'navigator', {
      value: { gpu },
      writable: true,
      configurable: true,
      enumerable: false,
    });
  } else if (!target.navigator.gpu) {
    Object.defineProperty(target.navigator, 'gpu', {
      value: gpu,
      writable: true,
      configurable: true,
      enumerable: false,
    });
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
  setupGlobalsOnTarget,
  requestAdapterFromCreate,
  requestDeviceFromRequestAdapter,
  buildProviderInfo,
  libraryFlavor,
};
