const MAX_SAFE_U64 = Number.MAX_SAFE_INTEGER;
const UINT32_MAX = 0xFFFF_FFFF;

// === Wrapper internals ===
// WebGPU interfaces expose only their attributes, so a wrapper's internal state
// (underscore fields, STYLE.md) must not be enumerable. Each wrapper prototype
// carries one accessor per name below: the first assignment defines a
// non-enumerable own data field, after which reads and writes are plain field
// accesses. test/unit/wrapper-internals.test.js keeps this list complete.
// That first assignment costs one Object.defineProperty for each field and
// object. The classes made for every submission (encoder, passes, command
// buffer, bind group) keep their fields private instead, with accessors of these names.
const WRAPPER_INTERNAL_FIELDS = Object.freeze([
  '__doe_readback_breakdown_ns', '_activePass', '_adapter', '_adapterInfo',
  '_autoLayoutEntriesByGroup', '_batched', '_bindGroupDirty', '_bindGroupOffsets',
  '_bindGroupPtrScratch', '_bindGroups', '_cachedLayouts', '_canvas', '_childViews', '_code', '_collectedRelease',
  '_commandObjects', '_commands', '_completedSerial', '_configuration', '_consumed',
  '_creationValidationError', '_currentTexture', '_deferredError', '_descriptor', '_destroyed',
  '_destroyedResourceKind', '_device', '_dimension', '_dispatchBatchScratch',
  '_dispatchFlushBreakdown', '_doeLastBindGroup0', '_emptyBindGroupPtrArray', '_encoder',
  '_ended', '_errorCollection', '_errorScopeDepth', '_errorScopes', '_eventListeners',
  '_explicitLayout', '_externallyOwned', '_features', '_finished',
  '_flushDeferredCopyNs', '_flushDeferredResolveNs', '_flushWaitCompletedNs',
  '_groupsSinceDispatch', '_immediates', '_indexBuffer', '_info', '_instance', '_invalid',
  '_invalidMessage', '_lazy', '_limits', '_lost', '_lostCallback', '_lostDeviceMapping',
  '_lostInfo', '_lostRegistrationAttempted', '_lostSupported', '_mapCell', '_mapMode',
  '_mapReadCopyUnmapNs', '_mapState', '_mappedBuffers', '_mappedRange', '_mappedRef',
  '_mappedWriteRanges', '_mappedZeroes', '_native', '_nativeCanvasContexts', '_nativeCanvasRelease',
  '_onuncapturederror', '_onuncapturederrorListener', '_open', '_openPass', '_openPromises', '_openReleases',
  '_ownedResources', '_pass', '_pendingMap', '_pendingSubmissions', '_pipeline', '_pipelineDirty',
  '_providerErrorEntries', '_providerErrorLog', '_providerErrorSeen', '_queue',
  '_releaseCallbacks', '_requestOptions', '_resolveLost', '_resourceLabel', '_resourceOwner',
  '_returnedRanges', '_singleBindGroupPtrArray', '_singleSubmitPtrArray', '_submitBreakdownNs',
  '_submitError', '_submitPtrScratch', '_submitted', '_submittedSerial',
  '_textureDestroyed', '_uncapturedErrorCallback', '_vertexBuffers', '_wgslLanguageFeatures',
  '_writeBatchScratch',
]);

let wrapperInternalDescriptors = null;
/** Prototypes of the wrapper classes that have made no resource yet. */
const UNNAMED_PROTOTYPES = new WeakSet();

function internalFieldDescriptor(name, initial = undefined) {
  return {
    configurable: true,
    enumerable: false,
    get() { return initial; },
    set(value) {
      Object.defineProperty(this, name, {
        value, writable: true, configurable: true, enumerable: false,
      });
    },
  };
}

function hideInternalFields(prototype, names = WRAPPER_INTERNAL_FIELDS) {
  // Default accessors capture only their field name, not a wrapper or native
  // resource. Build them once instead of allocating a set for every class.
  const descriptors = names === WRAPPER_INTERNAL_FIELDS
    ? (wrapperInternalDescriptors ??= names.map(name => internalFieldDescriptor(name))) : null;
  if (descriptors) UNNAMED_PROTOTYPES.add(prototype);
  let index = 0;
  for (const name of names) {
    const descriptor = descriptors?.[index++];
    if (Object.prototype.hasOwnProperty.call(prototype, name)) continue;
    Object.defineProperty(prototype, name, descriptor ?? internalFieldDescriptor(name));
  }
  return prototype;
}

function failValidation(path, message) {
  throw new Error(`${path}: ${message}`);
}

// A WebIDL conversion failure (wrong type, missing required member): a
// content-timeline TypeError, thrown even where validation errors are reported.
function failType(path, message) {
  throw new TypeError(`${path}: ${message}`);
}

// A Doe capability gap rather than a WebGPU validation failure: it always
// throws, even where a validation error would go to an error scope.
function failUnsupported(path, message) {
  const error = new Error(`${path}: ${message}`);
  error.code = 'DOE_UNSUPPORTED';
  throw error;
}

function describeResourceLabel(value, fallback = 'resource') {
  return value?._resourceLabel ?? fallback;
}

// A collected object releases the native reference it owns, as WebGPU drops an
// object that becomes unreachable. The held value never references the object.
// destroyResource() and forgetCollectedRelease() close its record first, so a
// native is released exactly once. Every native keeps the provider's device
// alive, so GPUDevice.destroy() releases what is left of its objects with
// releaseRemaining() instead of leaving the device to the collector.
const COLLECTED_RELEASES = new FinalizationRegistry(releaseRecord);

function releaseRecord(record) {
  const { native, release } = record;
  if (!closeRecord(record)) return;
  try {
    release(native);
  } catch {
    // A finalizer has no caller to report to; the provider already rejected
    // or released the native.
  }
}

// False when the native of `record` was released before.
function closeRecord(record) {
  if (!record || record.native === null) return false;
  record.native = null;
  const { previous, next } = record;
  if (previous) {
    previous.next = next;
    next.previous = previous;
    record.previous = record.next = null; // A closed record must not keep others.
  }
  return true;
}

function owningDevice(resource) {
  let owner = resource?._resourceOwner;
  while (owner && owner._resourceLabel !== 'GPUDevice') owner = owner._resourceOwner;
  return owner ?? null;
}

// The open records of a device form a ring with `_openReleases` as its fixed member: no lookup, no allocation.
function openRecord(device, record) {
  if (!device) return;
  let ring = device._openReleases;
  if (!ring) {
    ring = { previous: null, next: null };
    device._openReleases = ring.previous = ring.next = ring;
  }
  const { previous } = ring;
  record.previous = previous;
  record.next = ring;
  previous.next = ring.previous = record;
}

/** Release every native that `device` still has, newest first. Its wrappers keep none, and report the device as destroyed. */
function releaseRemaining(device) {
  const ring = device._openReleases;
  while (ring && ring.previous !== ring) {
    const record = ring.previous;
    const resource = record.target?.deref();
    if (!record.target) {
      record.isEndedByDevice = true;
    } else if (resource?._native === record.native) {
      resource._native = null;
      resource._destroyed = true;
      record.isEndedByDevice = true;
    }
    releaseRecord(record);
  }
}

// `isWhole`: nothing but `release` ends the object, its class has no destroy().
function makeRecord(native, release, target, isWhole) {
  return { native, release, target, isWhole, previous: null, next: null, isEndedByDevice: false };
}

// Registers `release(native)` to run when `target` is collected; a null native
// or missing release registers nothing. Re-registering replaces the record.
function releaseWhenCollected(target, native, release, isWhole = false) {
  if (native == null || typeof release !== 'function') return;
  forgetCollectedRelease(target);
  const record = makeRecord(native, release, new WeakRef(target), isWhole);
  openRecord(owningDevice(target), record);
  target._collectedRelease = record;
  COLLECTED_RELEASES.register(target, record, target);
}

// The same for a class made in large numbers: it keeps the record in a private
// field and reads its native from there, so the record needs no way back. It
// has no unregister token, which costs more than finding the record closed.
function ownNative(target, native, release, device) {
  const record = makeRecord(native, release, null, true);
  if (native != null && typeof release === 'function') {
    openRecord(device, record);
    COLLECTED_RELEASES.register(target, record);
  }
  return record;
}

function forgetCollectedRelease(target) {
  const record = target._collectedRelease;
  if (closeRecord(record) && record.target) COLLECTED_RELEASES.unregister(target);
}

// Every new object of a wrapper class starts with the same label and flags, so its prototype holds
// them. As own fields they would cost three calls of Object.defineProperty for every object.
function initClass(prototype, label) {
  for (const [name, initial] of [['_resourceLabel', label], ['_destroyed', false], ['_invalid', false]]) {
    Object.defineProperty(prototype, name, internalFieldDescriptor(name, initial));
  }
}

function initResource(target, label, owner = null, release = null) {
  if (target._resourceLabel !== label) {
    const prototype = Object.getPrototypeOf(target);
    if (UNNAMED_PROTOTYPES.delete(prototype)) initClass(prototype, label);
    else target._resourceLabel = label;
  }
  if (target._destroyed !== false) target._destroyed = false;
  if (target._invalid !== false) target._invalid = false;
  target._resourceOwner = owner;
  if (release) releaseWhenCollected(target, target._native, release, true);
  return target;
}

// An invalid object (WebGPU "invalid" state) results from a creation that
// failed validation.
// Every later use of it is itself a validation error.
function markInvalid(target, label = '') {
  target._invalid = true;
  target.label = typeof label === 'string' ? label : '';
  return target;
}

function isInvalidResource(value) {
  return value?._invalid === true;
}

// A pipeline owns the layouts it produced. They keep the provider's device
// alive, so releasing the pipeline releases them instead of leaving them to be
// collected. Bind groups made from them hold their own native reference.
function releaseOwnedResource(resource) {
  const record = resource._collectedRelease;
  if (!record?.isWhole || !record.release) {
    resource.destroy?.();
    return;
  }
  const layouts = resource._cachedLayouts;
  try {
    destroyResource(resource, record.release);
  } finally {
    for (const layout of layouts?.values() ?? []) {
      if (layout) releaseOwnedResource(layout);
    }
    layouts?.clear();
  }
}

function assertObject(value, path, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    failType(path, `${label} must be an object`);
  }
  return value;
}

function assertArray(value, path, label) {
  if (!Array.isArray(value)) {
    failType(path, `${label} must be an array`);
  }
  return value;
}

function assertBoolean(value, path, label) {
  if (typeof value !== 'boolean') {
    failValidation(path, `${label} must be a boolean`);
  }
  return value;
}

function assertString(value, path, label) {
  if (typeof value !== 'string') {
    failValidation(path, `${label} must be a string`);
  }
  return value;
}

function assertNonEmptyString(value, path, label) {
  if (assertString(value, path, label).length === 0) {
    failValidation(path, `${label} must not be empty`);
  }
  return value;
}

function assertIntegerInRange(value, path, label, options) {
  const min = options ? (options.min ?? 0) : 0;
  const max = options ? (options.max ?? MAX_SAFE_U64) : MAX_SAFE_U64;
  if (!Number.isInteger(value) || value < min || value > max) {
    failValidation(path, `${label} must be an integer in [${min}, ${max}]`);
  }
  return value;
}

function assertOptionalIntegerInRange(value, path, label, options) {
  if (value === undefined) {
    return value;
  }
  return assertIntegerInRange(value, path, label, options);
}

function validatePositiveInteger(value, label) {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer.`);
  }
}

function assertLiveResource(resource, path, label = null) {
  const native = resource?._native;
  if (native != null && !resource._destroyed && !resource._invalid) {
    const owner = resource._resourceOwner;
    // A view of a destroyed texture still encodes; the provider rejects the
    // submission (WebGPU validates destroyed textures at submit).
    if (!owner || !owner._destroyed || owner._resourceLabel === 'GPUTexture') return native;
    failValidation(
      path,
      `${label ?? describeResourceLabel(resource)} cannot be used after ${describeResourceLabel(owner, 'owning resource')} was destroyed`,
    );
  }
  const resourceLabel = label ?? describeResourceLabel(resource);
  if (!resource || typeof resource !== 'object' || !('_native' in resource)) {
    failType(path, `${resourceLabel} must be a Doe WebGPU object`);
  }
  if (resource._invalid === true) {
    failValidation(path, `${resourceLabel} is invalid because its creation failed validation`);
  }
  if (resource._collectedRelease?.isEndedByDevice) {
    failValidation(path, `${resourceLabel} cannot be used after GPUDevice was destroyed`);
  }
  failValidation(path, `${resourceLabel} was destroyed`);
}

function destroyResource(resource, release) {
  if (resource._destroyed || resource._native == null) {
    return;
  }
  const native = resource._native;
  forgetCollectedRelease(resource); // First: a bind group's native is that of its record.
  resource._native = null;
  try {
    release(native);
  } finally {
    resource._destroyed = true;
  }
}

// GPUOrigin3D: a sequence [x, y, z] or a dictionary; omitted members are 0.
function normalizeOrigin3D(origin, path, label) {
  if (origin === undefined) return { x: 0, y: 0, z: 0 };
  if (Array.isArray(origin)) {
    if (origin.length > 3) failValidation(path, `${label} must have at most 3 entries`);
    return { x: origin[0] ?? 0, y: origin[1] ?? 0, z: origin[2] ?? 0 };
  }
  const value = assertObject(origin, path, label);
  return { x: value.x ?? 0, y: value.y ?? 0, z: value.z ?? 0 };
}

// GPUExtent3D: a sequence [width, height, depth] with 1 to 3 entries, or a
// dictionary with a required width; height and depthOrArrayLayers default to 1.
function normalizeExtent3D(extent, path, label) {
  if (Array.isArray(extent)) {
    if (extent.length < 1 || extent.length > 3) failValidation(path, `${label} must have 1 to 3 entries`);
    return { width: extent[0], height: extent[1] ?? 1, depthOrArrayLayers: extent[2] ?? 1 };
  }
  const value = assertObject(extent, path, label);
  if (value.width === undefined) failValidation(path, `${label}.width is required`);
  return { width: value.width, height: value.height ?? 1, depthOrArrayLayers: value.depthOrArrayLayers ?? 1 };
}

export {
  releaseRemaining,
  WRAPPER_INTERNAL_FIELDS,
  hideInternalFields,
  MAX_SAFE_U64,
  UINT32_MAX,
  failValidation,
  failType,
  failUnsupported,
  describeResourceLabel,
  initResource,
  markInvalid,
  isInvalidResource,
  assertObject,
  assertArray,
  assertBoolean,
  assertString,
  assertNonEmptyString,
  assertIntegerInRange,
  assertOptionalIntegerInRange,
  validatePositiveInteger,
  assertLiveResource,
  destroyResource,
  releaseOwnedResource,
  releaseWhenCollected,
  ownNative,
  forgetCollectedRelease,
  normalizeOrigin3D,
  normalizeExtent3D,
};
