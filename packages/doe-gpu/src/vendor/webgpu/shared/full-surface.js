import { NATIVE_ERROR_FILTERS as ERROR_FILTER_MAP } from './provider-error-scopes.js';
import { observeDeviceCommandEncoder } from './command-replay-webgpu.js';
import {
  UINT32_MAX,
  failType,
  failValidation,
  failUnsupported,
  describeResourceLabel,
  initResource,
  hideInternalFields,
  markInvalid,
  isInvalidResource,
  assertObject,
  assertArray,
  assertBoolean,
  assertNonEmptyString,
  assertString,
  assertIntegerInRange,
  assertOptionalIntegerInRange,
  assertLiveResource,
  destroyResource,
  releaseRemaining,
  releaseWhenCollected,
  ownNative,
  normalizeOrigin3D,
  normalizeExtent3D,
} from './resource-lifecycle.js';
import {
  assertBufferDescriptor,
  assertTextureSize,
  assertBindGroupResource,
  normalizeRequestAdapterOptions,
  normalizeRequestDeviceDescriptor,
  normalizeSamplerDescriptor,
  normalizeTextureViewDescriptor,
  normalizeTextureFormat,
  normalizeTextureDescriptor,
  normalizeTextureDimension,
  normalizeQuerySetDescriptor,
  normalizePrimitiveState,
  normalizeBlendState,
  normalizeDepthStencilState,
  normalizeVertexBufferLayouts,
  normalizeBindGroupLayoutEntry,
} from './validation.js';
import {
  shaderCheckFailure,
} from './compiler-errors.js';
import {
  ALIGNMENT_LIMIT_NAMES,
  WEBGPU_DEFAULT_LIMITS,
} from './capabilities.js';
import { nextTurn } from './submitted-work.js';

function validateWriteBufferInput(data, dataOffset, size, path) {
  const isSharedArrayBuffer = typeof SharedArrayBuffer !== 'undefined' && data instanceof SharedArrayBuffer;
  assertIntegerInRange(dataOffset, path, 'dataOffset', { min: 0 });
  if (
    !ArrayBuffer.isView(data)
    && !(data instanceof ArrayBuffer)
    && !isSharedArrayBuffer
    && !Buffer.isBuffer(data)
  ) {
    failValidation(path, 'data must be a TypedArray, DataView, ArrayBuffer, SharedArrayBuffer, or Buffer');
  }
  if (size !== undefined) {
    assertIntegerInRange(size, path, 'size', { min: 0 });
  }
  const byteSource = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  // https://gpuweb.github.io/gpuweb/#dom-gpuqueue-writebuffer: offsets and
  // sizes count elements of a TypedArray and bytes otherwise; a range outside
  // the data is an OperationError.
  const elementSize = ArrayBuffer.isView(data) && typeof data.BYTES_PER_ELEMENT === 'number'
    ? data.BYTES_PER_ELEMENT
    : 1;
  const dataSize = byteSource.byteLength / elementSize;
  const contentsSize = size ?? dataSize - dataOffset;
  if (contentsSize < 0 || dataOffset + contentsSize > dataSize) {
    throw operationError(`${path}: data range ${dataOffset}+${contentsSize} exceeds the data size ${dataSize}`);
  }
  const start = dataOffset * elementSize;
  const end = start + contentsSize * elementSize;
  return dataOffset === 0 && end === byteSource.byteLength ? byteSource : byteSource.subarray(start, end);
}

function fastDefaultWriteBufferView(data, dataOffset, size) {
  if (dataOffset !== 0 || size !== undefined || !ArrayBuffer.isView(data)) {
    return null;
  }
  if (typeof data.BYTES_PER_ELEMENT !== 'number') {
    return null;
  }
  return data;
}

function normalizeWriteBufferBatchEntry(entry, index) {
  const path = `GPUQueue.__doeWriteBufferBatch.entries[${index}]`;
  const object = assertObject(entry, path, 'entry');
  const bufferOffset = object.offset ?? object.bufferOffset ?? 0;
  assertIntegerInRange(bufferOffset, path, 'offset', { min: 0 });
  const dataOffset = object.dataOffset ?? 0;
  const view = validateWriteBufferInput(object.data, dataOffset, object.size, path);
  return {
    buffer: object.buffer,
    bufferOffset,
    view,
  };
}

function escapeRegexLiteral(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// https://gpuweb.github.io/gpuweb/#abstract-opdef-resolving-gputextureaspect:
// the format a single-aspect view of a depth/stencil format has, or null when
// the format lacks that aspect.
const DEPTH_ASPECT_FORMATS = Object.freeze({
  depth16unorm: 'depth16unorm',
  depth24plus: 'depth24plus',
  depth32float: 'depth32float',
  'depth24plus-stencil8': 'depth24plus',
  'depth32float-stencil8': 'depth32float',
});
const STENCIL_FORMATS = new Set(['stencil8', 'depth24plus-stencil8', 'depth32float-stencil8']);

function textureAspectFormat(format, aspect) {
  if (aspect === 'depth-only') return DEPTH_ASPECT_FORMATS[format] ?? null;
  if (aspect === 'stencil-only') return STENCIL_FORMATS.has(format) ? 'stencil8' : null;
  return format;
}

function normalizeOrigin2DForExternalCopy(origin, path) {
  if (origin === undefined || origin === null) {
    return { x: 0, y: 0 };
  }
  if (Array.isArray(origin)) {
    return { x: origin[0] ?? 0, y: origin[1] ?? 0 };
  }
  const object = assertObject(origin, path, 'origin');
  return {
    x: object.x ?? 0,
    y: object.y ?? 0,
  };
}

function normalizeOrigin3DForExternalCopy(origin, path) {
  if (origin === undefined || origin === null) {
    return { x: 0, y: 0, z: 0 };
  }
  if (Array.isArray(origin)) {
    return { x: origin[0] ?? 0, y: origin[1] ?? 0, z: origin[2] ?? 0 };
  }
  const object = assertObject(origin, path, 'origin');
  return {
    x: object.x ?? 0,
    y: object.y ?? 0,
    z: object.z ?? 0,
  };
}

function assertShaderEntryPoint(shader, entryPoint, path) {
  const code = shader?._code;
  if (typeof code !== 'string' || code.length === 0) {
    return;
  }
  const pattern = new RegExp(`\\bfn\\s+${escapeRegexLiteral(entryPoint)}\\s*\\(`);
  if (!pattern.test(code)) {
    failValidation(path, `entry point "${entryPoint}" not found in shader module`);
  }
}

// WGSL block comments nest, so one pattern cannot remove them.
function withoutShaderComments(code) {
  let kept = '';
  let depth = 0;
  let from = 0;
  const marks = /\/\/|\/\*|\*\//g;
  const lineBreak = /[\n\v\f\r\u0085\u2028\u2029]/g;
  for (let mark = marks.exec(code); mark !== null; mark = marks.exec(code)) {
    if (mark[0] === '*/') {
      if (depth > 0 && --depth === 0) from = marks.lastIndex;
    } else if (mark[0] === '/*') {
      if (depth++ === 0) kept += `${code.slice(from, mark.index)} `;
    } else if (depth === 0) {
      kept += code.slice(from, mark.index);
      lineBreak.lastIndex = mark.index;
      from = lineBreak.exec(code)?.index ?? code.length;
      marks.lastIndex = from;
    }
  }
  return depth === 0 ? kept + code.slice(from) : kept;
}

// https://gpuweb.github.io/gpuweb/#abstract-opdef-get-the-entry-point: without
// a name, the module must have exactly one entry point for the stage.
function inferShaderEntryPoint(shader, explicitEntryPoint, stage, path, label) {
  if (explicitEntryPoint !== undefined && explicitEntryPoint !== null) {
    return assertNonEmptyString(explicitEntryPoint, path, label);
  }
  const code = shader?._code;
  if (typeof code === 'string' && code.length > 0) {
    const pattern = new RegExp(
      `@${escapeRegexLiteral(stage)}\\b(?:\\s+@\\w+(?:\\([^)]*\\))?)*\\s+fn\\s+([_\\p{XID_Start}][\\p{XID_Continue}]*)\\s*\\(`,
      'gu',
    );
    const names = Array.from(withoutShaderComments(code).matchAll(pattern), (match) => match[1]);
    if (names.length === 1) {
      return names[0];
    }
    if (names.length > 1) {
      failValidation(path, `${label} is required: the module has ${names.length} ${stage} entry points`);
    }
  }
  return 'main';
}

const FAST_PATH_NOT_APPLIED = Symbol('fastPathNotApplied');

// Detach an ArrayBuffer that getMappedRange returned, and say whether that worked. ArrayBuffer.prototype.transfer
// and .detached arrive in Node 21; the package supports Node 18, where transferring
// through structuredClone detaches memory that JavaScript owns, and only copies memory that
// an addon lent; bufferDetachRange handles that. An empty buffer has nothing to detach.
function detachArrayBuffer(buffer) {
  const { transfer } = ArrayBuffer.prototype;
  try {
    if (typeof transfer === 'function') {
      if (!buffer.detached) transfer.call(buffer, 0);
    } else if (buffer.byteLength > 0) {
      structuredClone(buffer, { transfer: [buffer] });
    }
  } catch {
    // Since Node 24 a buffer that the app marked as untransferable cannot be detached.
  }
  return buffer.byteLength === 0;
}

// A host range may outlive its buffer. Track each independently, without keeping either alive.
const hostRanges = new WeakMap();
const collectedHostRefs = new FinalizationRegistry(({ refs, ref }) => refs.delete(ref));

function trackHostObject(refs, target) {
  const ref = new WeakRef(target);
  refs.add(ref);
  collectedHostRefs.register(target, { refs, ref }, ref);
  return ref;
}

function detachHostRange(refs, ref) {
  collectedHostRefs.unregister(ref);
  refs.delete(ref);
  const data = ref.deref();
  if (data) detachArrayBuffer(data);
}

// WebGPU gives a mapped range a detach key, so that an app cannot move its memory. JavaScript cannot set one.
const REFUSED_TRANSFER = {
  value() { throw new TypeError('a mapped range cannot be transferred; copy it with slice()'); },
};

const canTransfer = 'transfer' in ArrayBuffer.prototype;
const HELD_MESSAGE = 'the app kept the memory of a mapped range, so the buffer cannot be used again';

function refuseTransfer(range) {
  if (!canTransfer) return;
  Object.defineProperty(range, 'transfer', REFUSED_TRANSFER);
  Object.defineProperty(range, 'transferToFixedLength', REFUSED_TRANSFER);
}

function operationError(message) {
  if (typeof DOMException === 'function') {
    return new DOMException(message, 'OperationError');
  }
  const error = new Error(message);
  error.name = 'OperationError';
  return error;
}

function createDeviceLostState(device) {
  if (device._lost instanceof Promise) {
    return;
  }
  device._lostInfo = null;
  device._resolveLost = null;
  device._lost = new Promise((resolve) => {
    device._resolveLost = resolve;
  });
}

function resolveDeviceLost(device, reason = 'unknown', message = '') {
  createDeviceLostState(device);
  if (device._lostInfo !== null) {
    return device._lostInfo;
  }
  const info = new GPUDeviceLostInfo(reason, message);
  device._lostInfo = info;
  device._resolveLost?.(info);
  return info;
}

// A destroyed or lost device: WebGPU makes its operations inert. Creation
// returns invalid objects, queue operations do nothing, nothing throws, and no
// error is generated.
function isDeviceLost(device) {
  return device != null && (device._destroyed === true || (device._lostInfo ?? null) !== null);
}

// Whether the device is lost, asked after a provider call failed. The provider reports a loss before that failure,
// but the report can take one whole turn of the event loop to arrive.
async function hasBeenLost(device) {
  for (let turn = 0; turn < 2 && !isDeviceLost(device); turn++) await nextTurn();
  return isDeviceLost(device);
}

// The maps and queue waits of a device that have not settled. WebGPU: a queue wait settles after all that were asked
// for before it. These are the package's own promises: following the program's would hide a rejection it never handles.
function openPromise(device) {
  const open = (device._openPromises ??= new Set());
  let end;
  const ended = new Promise((resolve) => {
    end = () => {
      open.delete(ended);
      resolve();
    };
  });
  open.add(ended);
  return end;
}

function openQueueWait(device) {
  const earlier = Promise.all(device._openPromises ?? []);
  device._openPromises?.clear(); // Whatever follows this wait also follows these.
  return { earlier, end: openPromise(device) };
}

function abortError(message) {
  if (typeof DOMException === 'function') {
    return new DOMException(message, 'AbortError');
  }
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

// Reports an error the package detected. Provider errors reported before it
// are delivered first, so every scope keeps the first error in call order.
function captureDeviceError(device, filter, error) {
  device._drainProviderErrors?.();
  return deliverDeviceError(device, filter, error);
}

// Delivers one error to the innermost scope with its filter, else as an
// uncapturederror event. A lost device discards errors (WebGPU), and while
// finish() collects its errors they are held for it instead.
function deliverDeviceError(device, filter, error) {
  if (isDeviceLost(device)) {
    return false;
  }
  if (Array.isArray(device._errorCollection)) {
    device._errorCollection.push({ filter, error });
    return true;
  }
  const scopes = Array.isArray(device._errorScopes) ? device._errorScopes : [];
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    const scope = scopes[index];
    if (scope.filter !== filter) {
      continue;
    }
    if (scope.error === null) {
      scope.error = error;
    }
    return true;
  }

  queueUncapturedError(device, error);
  return false;
}

function uncapturedErrorKind(error) {
  if (error instanceof GPUOutOfMemoryError) return 'out of memory';
  return error instanceof GPUInternalError ? 'internal' : 'validation';
}

// uncapturederror fires after the call that generated the error, so a listener
// that throws cannot interrupt that call, nor drop errors still being
// delivered. It fires before anything the app awaits: the error is on the
// console before the wrong result it causes. preventDefault() silences the
// console (https://gpuweb.github.io/gpuweb/#abstract-opdef-dispatch-error).
function queueUncapturedError(device, error) {
  queueMicrotask(() => {
    const event = new GPUUncapturedErrorEvent('uncapturederror', { error, cancelable: true });
    dispatchDeviceEvent(device, 'uncapturederror', event);
    if (!event.defaultPrevented) console.warn(`WebGPU uncaptured ${uncapturedErrorKind(error)} error: ${error.message}`);
  });
}

// A listener's exception is reported as uncaught, as EventTarget does, and
// the remaining listeners still run.
function invokeListener(device, listener, event) {
  try {
    if (typeof listener === 'function') {
      listener.call(device, event);
    } else if (typeof listener?.handleEvent === 'function') {
      listener.handleEvent(event);
    }
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
  }
}

function reportValidationError(device, message) {
  captureDeviceError(device, 'validation', new GPUValidationError(message));
}

// Runs run() (an encoder or bundle finish) collecting the errors it reports,
// package and provider alike, in order: finish() reports at most one.
function collectDeviceErrors(device, run) {
  if (typeof device?._collectErrors !== 'function') {
    return { result: run(), errors: [] };
  }
  return device._collectErrors(run);
}

function gpuErrorFromCreationFailure(filter, error) {
  const message = error?.message ?? String(error);
  if (filter === 'out-of-memory') {
    return new GPUOutOfMemoryError(message);
  }
  if (filter === 'internal') {
    return new GPUInternalError(message);
  }
  return new GPUValidationError(message);
}

// TypeError and RangeError are content-timeline exceptions in WebGPU, and an
// unsupported Doe capability is not a validation failure: those always throw.
function isReportableCreationError(error) {
  return !(error instanceof TypeError)
    && !(error instanceof RangeError)
    && error?.code !== 'DOE_UNSUPPORTED';
}

// The kind of destroyed resource a bind group entry names, or null: a view
// made after its texture's destroy(), a destroyed GPUTexture, or a destroyed
// GPUBuffer given directly or as a GPUBufferBinding.
function destroyedBindingKind(resource) {
  if (resource?._textureDestroyed === true
    || (resource?._resourceLabel === 'GPUTexture' && resource._destroyed && !resource._invalid)) return 'texture';
  const buffer = resource?._resourceLabel === 'GPUBuffer' ? resource : resource?.buffer;
  if (buffer?._resourceLabel === 'GPUBuffer' && buffer._destroyed && !buffer._invalid) return 'buffer';
  return null;
}

// GPUProgrammableStage.constants is record<USVString, GPUPipelineConstantValue>
// and GPUPipelineConstantValue is a (restricted) double: a value that is not
// a finite number after ToNumber is a TypeError (WebIDL).
function normalizePipelineConstants(constants, path, label) {
  if (constants === undefined || constants === null) return null;
  if (typeof constants !== 'object' && typeof constants !== 'function') {
    throw new TypeError(`${path}: ${label} must be a record of numbers`);
  }
  const normalized = {};
  for (const key of Object.keys(constants)) {
    const value = constants[key];
    if (typeof value === 'bigint' || typeof value === 'symbol') {
      throw new TypeError(`${path}: ${label}.${key} must be a number`);
    }
    const number = Number(value);
    if (!Number.isFinite(number)) {
      throw new TypeError(`${path}: ${label}.${key} must be a finite number`);
    }
    normalized[key] = number;
  }
  return normalized;
}

function labelOf(descriptor) {
  return typeof descriptor?.label === 'string' ? descriptor.label : '';
}

// Attributes an invalid texture still reports, taken from its descriptor.
function invalidTextureMeta(descriptor) {
  const size = descriptor?.size;
  const extent = Array.isArray(size)
    ? { width: size[0], height: size[1], depthOrArrayLayers: size[2] }
    : (size ?? {});
  const count = (value, fallback) => (Number.isInteger(value) && value >= 0 ? value : fallback);
  return {
    width: count(extent.width, 1),
    height: count(extent.height, 1),
    depthOrArrayLayers: count(extent.depthOrArrayLayers, 1),
    mipLevelCount: count(descriptor?.mipLevelCount, 1),
    sampleCount: count(descriptor?.sampleCount, 1),
    dimension: typeof descriptor?.dimension === 'string' ? descriptor.dimension : '2d',
    format: typeof descriptor?.format === 'string' ? descriptor.format : 'rgba8unorm',
    usage: count(descriptor?.usage, 0),
    viewFormats: Array.isArray(descriptor?.viewFormats) ? descriptor.viewFormats : [],
  };
}

function isObjectRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function resolveFastBufferBindingResource(resource, path, index) {
  if (!isObjectRecord(resource)) {
    return null;
  }
  if ('buffer' in resource) {
    const buffer = assertLiveResource(resource.buffer, path, 'GPUBuffer');
    const offset = assertOptionalIntegerInRange(
      resource.offset ?? 0,
      path,
      `descriptor.entries[${index}].resource.offset`,
      { min: 0 },
    );
    if (resource.size !== undefined) {
      assertIntegerInRange(resource.size, path, `descriptor.entries[${index}].resource.size`, { min: 1 });
      return null;
    }
    return { buffer, offset: offset ?? 0 };
  }
  if ('_native' in resource) {
    const label = describeResourceLabel(resource);
    // Only a GPUBuffer is a buffer binding; a GPUTexture binds its default view.
    if (label !== 'GPUBuffer') {
      return null;
    }
    return {
      buffer: assertLiveResource(resource, path, 'GPUBuffer'),
      offset: 0,
    };
  }
  return null;
}

function tryCreateBufferBindGroupFast4(backend, device, layoutNative, bindGroupDescriptor) {
  if (typeof backend.deviceCreateBufferBindGroupFlat4 !== 'function') {
    return FAST_PATH_NOT_APPLIED;
  }
  if (bindGroupDescriptor.label !== undefined && bindGroupDescriptor.label !== '') {
    return FAST_PATH_NOT_APPLIED;
  }
  const path = 'GPUDevice.createBindGroup';
  const entries = bindGroupDescriptor.entries ?? [];
  if (!Array.isArray(entries) || entries.length > 4) {
    return FAST_PATH_NOT_APPLIED;
  }
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let buffer0 = null;
  let buffer1 = null;
  let buffer2 = null;
  let buffer3 = null;
  let offset0 = 0;
  let offset1 = 0;
  let offset2 = 0;
  let offset3 = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!isObjectRecord(entry)) {
      return FAST_PATH_NOT_APPLIED;
    }
    const resource = resolveFastBufferBindingResource(entry.resource, path, index);
    if (resource === null) {
      return FAST_PATH_NOT_APPLIED;
    }
    const binding = assertIntegerInRange(entry.binding, path, `descriptor.entries[${index}].binding`, { min: 0, max: UINT32_MAX });
    if (index === 0) {
      b0 = binding;
      buffer0 = resource.buffer;
      offset0 = resource.offset;
    } else if (index === 1) {
      b1 = binding;
      buffer1 = resource.buffer;
      offset1 = resource.offset;
    } else if (index === 2) {
      b2 = binding;
      buffer2 = resource.buffer;
      offset2 = resource.offset;
    } else {
      b3 = binding;
      buffer3 = resource.buffer;
      offset3 = resource.offset;
    }
  }
  const native = backend.deviceCreateBufferBindGroupFlat4(
    device,
    layoutNative,
    entries.length,
    b0,
    buffer0,
    offset0,
    b1,
    buffer1,
    offset1,
    b2,
    buffer2,
    offset2,
    b3,
    buffer3,
    offset3,
    bindGroupDescriptor.label || undefined,
  );
  return native === undefined ? FAST_PATH_NOT_APPLIED : native;
}

class GPUError extends Error {
  constructor(message) { super(message); this.name = 'GPUError'; }
}
class GPUValidationError extends GPUError {
  constructor(message) { super(message); this.name = 'GPUValidationError'; }
}
class GPUOutOfMemoryError extends GPUError {
  constructor(message) { super(message ?? ''); this.name = 'GPUOutOfMemoryError'; }
}
class GPUInternalError extends GPUError {
  constructor(message) { super(message ?? ''); this.name = 'GPUInternalError'; }
}

/** The error for what an error scope reported, or null for none. */
function createGpuError(result) {
  if (!result || result.type === 'no-error') {
    return null;
  }
  const message = result.message ?? '';
  let error;
  if (result.type === 'validation') {
    error = new GPUValidationError(message);
  } else if (result.type === 'out-of-memory') {
    error = new GPUOutOfMemoryError(message);
  } else if (result.type === 'internal') {
    error = new GPUInternalError(message);
  } else {
    error = new Error(message);
    error.name = 'GPUError';
  }
  error.type = result.type ?? 'unknown';
  return error;
}
class GPUPipelineError extends DOMException {
  constructor(message, options) {
    super(message, 'GPUPipelineError');
    this.reason = options?.reason ?? 'internal';
  }
}

function wrapPipelineError(error) {
  if (error instanceof TypeError || error instanceof RangeError) {
    return error;
  }
  if (error instanceof Error) {
    const message = error.message ?? '';
    const reason = error.reason
      ?? (error.name === 'GPUValidationError'
        || message.startsWith('GPUDevice.createComputePipeline')
        || message.startsWith('GPUDevice.createComputePipelineAsync')
        || message.startsWith('GPUDevice.createRenderPipeline')
        || message.startsWith('GPUDevice.createRenderPipelineAsync')
        || message.startsWith('createComputePipeline requires')
        || message.startsWith('createRenderPipeline requires')
        || message.startsWith('createComputePipeline:')
        || message.startsWith('createRenderPipeline:')
        ? 'validation'
        : 'internal');
    return new GPUPipelineError(message, { reason });
  }
  return error;
}
class GPUDeviceLostInfo {
  constructor(reason, message) {
    this.reason = reason ?? 'unknown';
    this.message = message ?? '';
  }
}
class GPUUncapturedErrorEvent extends Event {
  constructor(type, init) {
    super(type, { cancelable: Boolean(init?.cancelable) });
    this.error = init?.error ?? null;
  }
}

function ensureDeviceEventListeners(device) {
  if (!(device._eventListeners instanceof Map)) {
    device._eventListeners = new Map();
  }
  return device._eventListeners;
}

// EventTarget subset: a listener is a function or an object with handleEvent;
// the once option removes it before its first call; duplicates are ignored.
function addDeviceEventListener(device, type, listener, options) {
  if (listener === null || (typeof listener !== 'function' && typeof listener !== 'object')) {
    return;
  }
  const listeners = ensureDeviceEventListeners(device);
  const typeListeners = listeners.get(type) ?? new Map();
  if (!typeListeners.has(listener)) {
    typeListeners.set(listener, { once: typeof options === 'object' && options !== null && Boolean(options.once) });
  }
  listeners.set(type, typeListeners);
}

// GPUDevice.onuncapturederror is an event handler attribute: setting it
// adds one listener (at that point in the listener order) that calls the
// current handler, changing it keeps that listener, and null removes it
// (https://html.spec.whatwg.org/#event-handler-attributes).
function setUncapturedErrorAttribute(device, handler) {
  const previous = device._onuncapturederror;
  device._onuncapturederror = handler ?? null;
  device._onuncapturederrorListener ??= (event) => {
    if (typeof device._onuncapturederror === 'function') device._onuncapturederror.call(device, event);
  };
  if (typeof handler === 'function' && typeof previous !== 'function') {
    addDeviceEventListener(device, 'uncapturederror', device._onuncapturederrorListener);
  } else if (typeof handler !== 'function') {
    removeDeviceEventListener(device, 'uncapturederror', device._onuncapturederrorListener);
  }
}

function removeDeviceEventListener(device, type, listener) {
  const listeners = device._eventListeners;
  if (!(listeners instanceof Map)) {
    return;
  }
  const typeListeners = listeners.get(type);
  if (!(typeListeners instanceof Map)) {
    return;
  }
  typeListeners.delete(listener);
  if (typeListeners.size === 0) {
    listeners.delete(type);
  }
}

function dispatchDeviceEvent(device, type, event) {
  const listeners = device._eventListeners;
  if (!(listeners instanceof Map)) {
    return;
  }
  const typeListeners = listeners.get(type);
  if (!(typeListeners instanceof Map)) {
    return;
  }
  for (const [listener, entry] of [...typeListeners]) {
    if (entry.once) {
      removeDeviceEventListener(device, type, listener);
    }
    invokeListener(device, listener, event);
  }
}

// GPUAdapterInfo, GPUCompilationInfo and GPUCompilationMessage are interfaces
// with no constructor: the package's objects carry their prototypes so
// `instanceof` holds, and keep the provider's fields as frozen own properties.
class DoeGPUAdapterInfo {}
class DoeGPUCompilationInfo {}
class DoeGPUCompilationMessage {}

function interfaceObject(Interface, fields) {
  return Object.freeze(Object.assign(Object.create(Interface.prototype), fields));
}

// GPUAdapter.info and GPUDevice.adapterInfo are each [SameObject], and are
// different objects from one another.
function adapterInfoObject(fields) {
  return interfaceObject(DoeGPUAdapterInfo, fields ?? EMPTY_ADAPTER_INFO);
}

function compilationInfoObject(info) {
  const messages = Array.isArray(info?.messages) ? info.messages : [];
  return interfaceObject(DoeGPUCompilationInfo, {
    messages: Object.freeze(messages.map((message) => interfaceObject(DoeGPUCompilationMessage, message))),
  });
}

const EMPTY_ADAPTER_INFO = Object.freeze({
  vendor: '',
  architecture: '',
  device: '',
  description: '',
  subgroupMinSize: 0,
  subgroupMaxSize: 0,
});

const CORE_FEATURES_AND_LIMITS = 'core-features-and-limits';
const MAX_ALIGNMENT_LIMIT = 2 ** 31;
const MAX_QUERY_SET_COUNT = 4096;

function isPowerOfTwo(value) {
  return Number.isInteger(value) && value > 0 && (value & (value - 1)) === 0;
}

function createFullSurfaceClasses({
  globals,
  backend,
  encoderClasses,
}) {
  let classes = null;
  function normalizeErrorFilter(filter, path) {
    if (!Object.hasOwn(ERROR_FILTER_MAP, filter)) {
      failType(path, `invalid filter "${filter}"; must be "validation", "out-of-memory", or "internal"`);
    }
    return ERROR_FILTER_MAP[filter];
  }

  // === WebGPU error semantics for synchronous creation ===
  // A creation that fails validation reports exactly one error and returns an
  // invalid object; it never throws, observed or not. `create` returns the new
  // object, or null when the provider rejected the descriptor.
  //
  // One ordered owner: every provider error reaches the package's log through
  // the native uncaptured-error callback (no native error scopes are pushed),
  // and the package delivers provider and package errors to its own scopes in
  // the order they happened. The log's sequence is read without a native call,
  // so a successful creation costs two reads. Errors the provider reported
  // during the call make the result invalid and are delivered as they are; a
  // rejection without a report gets one package error.
  function createReportingErrors(device, path, create, makeInvalid) {
    if (isDeviceLost(device)) {
      return makeInvalid();
    }
    const logged = device?._providerErrorLog === true;
    if (logged) {
      device._drainProviderErrors();
    }
    const mark = logged ? backend.providerErrorMark() : null;
    let created;
    try {
      created = create();
    } catch (error) {
      if (!isReportableCreationError(error)) {
        throw error;
      }
      captureDeviceError(device, 'validation', gpuErrorFromCreationFailure('validation', error));
      return makeInvalid();
    }
    const reported = logged ? device._takeProviderErrorsSince(mark) : [];
    for (const error of reported) {
      // The provider does not know which call it serves, and an uncaptured
      // error has no stack to show it.
      if (!error.message.startsWith(path)) error.message = `${path}: ${error.message}`;
      deliverDeviceError(device, error.type, error);
    }
    if (created !== null) {
      if (reported.length > 0) markInvalid(created, created.label);
      return created;
    }
    // Without a provider log (Bun) nothing shows whether the provider
    // reported, and its native scopes are not read back, so the package
    // reports the rejection itself.
    if (reported.length === 0) {
      deliverDeviceError(device, 'validation', new GPUValidationError(`${path}: the provider rejected the descriptor without reporting an error`));
    }
    return makeInvalid();
  }

  function providerRejection(path) {
    return new Error(`${path}: the provider rejected the descriptor`);
  }

  // Creates and throws the provider's error instead of reporting it, for async
  // pipeline creation: its promise rejects and no error is dispatched.
  function createWithProviderMessage(device, path, create) {
    if (device?._providerErrorLog !== true) {
      const value = create();
      if (value !== null) return value;
      throw providerRejection(path);
    }
    device._drainProviderErrors();
    const mark = backend.providerErrorMark();
    let value;
    try {
      value = create();
    } catch (error) {
      device._takeProviderErrorsSince(mark);
      throw error;
    }
    const reported = device._takeProviderErrorsSince(mark);
    if (reported.length > 0) {
      throw new Error(`${path}: ${reported[0].message}`);
    }
    if (value === null) {
      throw providerRejection(path);
    }
    return value;
  }

  function reportInvalidUse(device, path, resource) {
    reportValidationError(
      device,
      `${path}: ${describeResourceLabel(resource)} is invalid because its creation failed validation`,
    );
  }

  function validateRequiredFeatures(adapter, descriptor) {
    for (const feature of descriptor?.requiredFeatures ?? []) {
      if (!adapter.features.has(feature)) {
        throw new TypeError(`GPUAdapter.requestDevice: required feature "${feature}" is not supported by this adapter`);
      }
    }
  }

  const STAGE_STORAGE_LIMITS = [
    ['maxStorageBuffersPerShaderStage', ['maxStorageBuffersInVertexStage', 'maxStorageBuffersInFragmentStage']],
    ['maxStorageTexturesPerShaderStage', ['maxStorageTexturesInVertexStage', 'maxStorageTexturesInFragmentStage']],
  ];

  function validateRequiredLimitValue(name, value, adapterLimits) {
    if (!(name in WEBGPU_DEFAULT_LIMITS)) {
      throw operationError(`GPUAdapter.requestDevice: requiredLimits.${name} is not a supported limit`);
    }
    if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
      throw new TypeError(`GPUAdapter.requestDevice: requiredLimits.${name} must be a non-negative safe integer`);
    }
    if (!Number.isInteger(value)) {
      throw operationError(`GPUAdapter.requestDevice: requiredLimits.${name} must be an integer`);
    }
    const adapterValue = adapterLimits[name] ?? WEBGPU_DEFAULT_LIMITS[name];
    if (ALIGNMENT_LIMIT_NAMES.has(name)) {
      if (value > MAX_ALIGNMENT_LIMIT || !isPowerOfTwo(value) || value < adapterValue) {
        throw operationError(`GPUAdapter.requestDevice: requiredLimits.${name} is not supported by this adapter`);
      }
      return;
    }
    if (value > adapterValue) {
      throw operationError(`GPUAdapter.requestDevice: requiredLimits.${name} is not supported by this adapter`);
    }
  }

  function resolveDeviceLimits(adapter, descriptor) {
    const limits = { ...WEBGPU_DEFAULT_LIMITS };
    const requiredLimits = descriptor?.requiredLimits;
    if (requiredLimits === undefined) {
      return Object.freeze(limits);
    }
    const adapterLimits = adapter.limits;
    for (const [name, value] of Object.entries(requiredLimits)) {
      if (value === undefined) {
        continue;
      }
      validateRequiredLimitValue(name, value, adapterLimits);
      if (ALIGNMENT_LIMIT_NAMES.has(name)) {
        limits[name] = Math.min(WEBGPU_DEFAULT_LIMITS[name], value);
      } else {
        limits[name] = Math.max(WEBGPU_DEFAULT_LIMITS[name], value);
      }
    }
    // https://gpuweb.github.io/gpuweb/#a-new-device: the per-stage storage
    // limits rise to the stage-specific ones, and a core device's
    // stage-specific limits then equal the per-stage limits.
    for (const [perStage, stages] of STAGE_STORAGE_LIMITS) {
      limits[perStage] = Math.max(limits[perStage], ...stages.map((stage) => limits[stage]));
      if (adapter.features.has(CORE_FEATURES_AND_LIMITS)) {
        for (const stage of stages) limits[stage] = limits[perStage];
      }
    }
    return Object.freeze(limits);
  }

  /* The native providers know only the per-stage storage limits: a required
   * stage-specific limit reaches them as its per-stage limit. */
  function nativeRequestDeviceDescriptor(descriptor) {
    const requiredLimits = descriptor?.requiredLimits;
    if (requiredLimits === undefined) return descriptor;
    const limits = { ...requiredLimits };
    for (const [perStage, stages] of STAGE_STORAGE_LIMITS) {
      const values = [perStage, ...stages].map((name) => limits[name]).filter((value) => value !== undefined);
      for (const stage of stages) delete limits[stage];
      if (values.length > 0) limits[perStage] = Math.max(...values);
    }
    return { ...descriptor, requiredLimits: limits };
  }

  function autoLayoutEntryKind(entry) {
    if (entry.buffer) return 'buffer';
    if (entry.sampler) return 'sampler';
    if (entry.texture) return 'texture';
    if (entry.storageTexture) return 'storageTexture';
    if (entry.externalTexture) return 'externalTexture';
    return 'unknown';
  }

  function autoLayoutEntriesCompatible(left, right) {
    const kind = autoLayoutEntryKind(left);
    if (kind !== autoLayoutEntryKind(right)) {
      return false;
    }
    switch (kind) {
      case 'buffer':
        return left.buffer.type === right.buffer.type;
      case 'sampler':
        return left.sampler.type === right.sampler.type;
      case 'texture':
        return left.texture.sampleType === right.texture.sampleType
          && left.texture.viewDimension === right.texture.viewDimension
          && left.texture.multisampled === right.texture.multisampled;
      case 'storageTexture':
        return left.storageTexture.access === right.storageTexture.access
          && left.storageTexture.format === right.storageTexture.format
          && left.storageTexture.viewDimension === right.storageTexture.viewDimension;
      case 'externalTexture':
        return true;
      default:
        return false;
    }
  }

  function mergeAutoLayoutEntriesByGroup(target, source, path) {
    if (!(source instanceof Map)) {
      return target;
    }
    for (const [group, entries] of source) {
      const merged = target.get(group) ?? [];
      const bindingToIndex = new Map(merged.map((entry, index) => [entry.binding, index]));
      for (const entry of entries) {
        const existingIndex = bindingToIndex.get(entry.binding);
        if (existingIndex === undefined) {
          const copy = { ...entry };
          merged.push(copy);
          bindingToIndex.set(copy.binding, merged.length - 1);
          continue;
        }
        const existing = merged[existingIndex];
        if (!autoLayoutEntriesCompatible(existing, entry)) {
          failValidation(path, `layout: "auto" resolves binding ${entry.binding} in group ${group} to incompatible declarations across shader stages`);
        }
        existing.visibility |= entry.visibility;
      }
      merged.sort((left, right) => left.binding - right.binding);
      target.set(group, merged);
    }
    return target;
  }

  // A render pipeline may omit the fragment stage (depth/stencil only) and may
  // leave color target slots null. fragmentTarget keeps the first non-null
  // target for backends that carry a single target.
  function normalizeFragmentStage(renderDescriptor, features, path) {
    if (renderDescriptor.fragment === undefined || renderDescriptor.fragment === null) {
      if (!renderDescriptor.depthStencil) {
        failValidation(path, 'descriptor needs a fragment stage or a depthStencil state');
      }
      return { fragmentModule: null, fragmentEntryPoint: null, fragmentConstants: null, fragmentTargets: [], fragmentTarget: null };
    }
    const fragment = assertObject(renderDescriptor.fragment, path, 'descriptor.fragment');
    const fragmentModule = assertLiveResource(fragment.module, path, 'GPUShaderModule');
    const targets = assertArray(fragment.targets ?? [], path, 'descriptor.fragment.targets').map((target, index) => {
      if (target === null || target === undefined) return null;
      const label = `descriptor.fragment.targets[${index}]`;
      const object = assertObject(target, path, label);
      return {
        ...object,
        format: normalizeTextureFormat(object.format, path, `${label}.format`, features),
        blend: normalizeBlendState(object.blend, path, `${label}.blend`),
      };
    });
    if (!targets.some(Boolean) && !renderDescriptor.depthStencil) {
      failValidation(path, 'descriptor.fragment.targets needs a color target when there is no depthStencil state');
    }
    return {
      fragmentModule,
      fragmentEntryPoint: inferShaderEntryPoint(fragment.module, fragment.entryPoint, 'fragment', path, 'descriptor.fragment.entryPoint'),
      fragmentConstants: normalizePipelineConstants(fragment.constants, path, 'descriptor.fragment.constants'),
      fragmentTargets: targets,
      fragmentTarget: targets.find(Boolean) ?? null,
    };
  }

  function renderAutoLayoutEntriesByGroup(renderDescriptor, path) {
    if (typeof backend.requireAutoLayoutEntriesFromNative !== 'function') {
      return null;
    }
    const layout = renderDescriptor.layout;
    if (layout !== 'auto' && layout !== undefined && layout !== null) {
      return null;
    }
    const vertexEntries = backend.requireAutoLayoutEntriesFromNative(
      renderDescriptor.vertexModule,
      globals.GPUShaderStage.VERTEX,
      path,
    );
    const fragmentEntries = renderDescriptor.fragmentModule
      ? backend.requireAutoLayoutEntriesFromNative(
        renderDescriptor.fragmentModule,
        globals.GPUShaderStage.FRAGMENT,
        path,
      )
      : null;
    if (!vertexEntries && !fragmentEntries) {
      return null;
    }
    const merged = new Map();
    mergeAutoLayoutEntriesByGroup(merged, vertexEntries, path);
    mergeAutoLayoutEntriesByGroup(merged, fragmentEntries, path);
    return merged;
  }

  // An invalid buffer keeps a real stand-in allocation so that mappedAtCreation
  // still yields a mapping; only mapping calls reach it.
  // A buffer created mappedAtCreation on a lost device has no allocation; its
  // mapping is host memory that unmap() discards.
  function lostDeviceMapping(buffer) {
    return buffer._lostDeviceMapping ?? null;
  }

  function bufferMappingNative(buffer, path) {
    if (buffer._invalid && buffer._native != null && !buffer._destroyed) {
      return buffer._native;
    }
    return assertLiveResource(buffer, path, 'GPUBuffer');
  }

  class DoeGPUBuffer {
    constructor(native, instance, size, usage, queue, owner) {
      this._native = native;
      this._instance = instance;
      this._queue = queue;
      this.size = size;
      this.usage = usage;
      this.label = '';
      // The release callback needs the provider's map state. A host mapping never maps its stand-in.
      this._mapCell = { state: 'unmapped', isHeld: false };
      initResource(this, 'GPUBuffer', owner);
      if (backend.initBufferState) {
        backend.initBufferState(this);
      }
      if (typeof backend.bufferRelease === 'function') {
        const mapCell = this._mapCell;
        releaseWhenCollected(this, native, (handle) => {
          // A buffer collected while mapped keeps its native: a mapped range
          // may still view its memory.
          if (mapCell.state !== 'mapped' && !mapCell.isHeld) backend.bufferRelease(handle);
        });
      }
    }

    get _mapState() {
      return this._lostDeviceMapping != null ? 'mapped' : this._mapCell.state;
    }

    set _mapState(state) {
      this._mapCell.state = state;
    }

    get mapState() {
      if (this._lostDeviceMapping == null && typeof backend.bufferGetMapState === 'function' && this._native != null) {
        const nativeState = backend.bufferGetMapState(this, this._native);
        if (typeof nativeState === 'string') {
          this._mapState = nativeState;
        }
      }
      return this._mapState ?? 'unmapped';
    }

    // https://gpuweb.github.io/gpuweb/#dom-gpubuffer-mapasync: a buffer already
    // mapped or with a pending map rejects at once; every other invalid call
    // generates a validation error and rejects after the device timeline. Both
    // reject with OperationError; cancellation (unmap, destroy) with AbortError.
    async mapAsync(mode, offset = 0, size) {
      const end = openPromise(this._resourceOwner);
      try {
        await this._mapAsync(mode, offset, this._checkMapState(mode, offset, size));
      } finally {
        end();
      }
    }

    /** What rejects at once throws here, before mapAsync waits for anything. Returns the size of the range. */
    _checkMapState(mode, offset, size) {
      const path = 'GPUBuffer.mapAsync';
      assertIntegerInRange(mode, path, 'mode', { min: 0, max: UINT32_MAX });
      assertIntegerInRange(offset, path, 'offset', { min: 0 });
      const rangeSize = size === undefined ? Math.max(0, this.size - offset) : size;
      assertIntegerInRange(rangeSize, path, 'size', { min: 0 });
      if (this._mapState === 'mapped' || this._mapState === 'pending') {
        throw this._invalidMap('buffer is already mapped or mapping is pending');
      }
      if (this._mapCell.isHeld) throw this._invalidMap(HELD_MESSAGE);
      return rangeSize;
    }

    _invalidMap(message) {
      const text = `GPUBuffer.mapAsync: ${message}`;
      captureDeviceError(this._resourceOwner, 'validation', new GPUValidationError(text));
      return operationError(text);
    }

    async _mapAsync(mode, offset, rangeSize) {
      const path = 'GPUBuffer.mapAsync';
      const message = this._creationValidationError ? 'buffer was created as a validation-error fallback object'
        : this._destroyed ? 'buffer was destroyed'
          : mode !== globals.GPUMapMode.READ && mode !== globals.GPUMapMode.WRITE ? 'mode must be GPUMapMode.READ or GPUMapMode.WRITE'
            : (this.usage & (mode === globals.GPUMapMode.READ ? globals.GPUBufferUsage.MAP_READ : globals.GPUBufferUsage.MAP_WRITE)) === 0
              ? `buffer usage does not include ${mode === globals.GPUMapMode.READ ? 'MAP_READ' : 'MAP_WRITE'}`
              : offset % 8 !== 0 ? 'offset must be a multiple of 8'
                : rangeSize % 4 !== 0 ? 'size must be a multiple of 4'
                  : offset + rangeSize > this.size ? `mapped range ${offset}+${rangeSize} exceeds buffer size ${this.size}`
                    : null;
      // The pending request is identified by its own token, so a request that
      // unmap or destroy cancelled never settles a later request's state.
      const request = { abort: null, unmapped: false };
      this._pendingMap = request;
      this._mapState = 'pending';
      this._trackMappedBuffer();
      const cancelled = () => this._pendingMap !== request || this._destroyed || isDeviceLost(this._resourceOwner);
      const settle = () => {
        if (this._pendingMap === request) {
          this._pendingMap = null;
          this._mapState = 'unmapped';
          this._untrackMappedBuffer();
        }
      };
      if (isDeviceLost(this._resourceOwner)) {
        await Promise.resolve();
        settle();
        throw abortError(`${path}: the device is lost`);
      }
      if (message !== null) {
        const error = this._invalidMap(message);
        await Promise.resolve();
        const aborted = this._pendingMap !== request;
        settle();
        throw aborted ? abortError(`${path}: mapping was cancelled before it resolved`) : error;
      }
      let native = null;
      try {
        native = bufferMappingNative(this, path);
        const cancelledPromise = new Promise((_, reject) => { request.abort = reject; });
        // A backend may resolve to false when `cancelled` stopped it before anything was mapped.
        const nativeMap = Promise.resolve(backend.bufferMapAsync(this, native, mode, offset, rangeSize, cancelled));
        nativeMap.then((isMapped) => {
          if (isMapped !== false && cancelled() && !request.unmapped && native != null && !this._destroyed
            && typeof backend.bufferUnmap === 'function') {
            request.unmapped = true;
            try {
              backend.bufferUnmap(native, this);
            } catch {
              // Cancellation already aborts the mapping call.
            }
          }
        }, () => {});
        if (await Promise.race([nativeMap, cancelledPromise]) === false) request.unmapped = true;
      } catch (error) {
        settle();
        if (error?.name !== 'AbortError' && await hasBeenLost(this._resourceOwner)) throw abortError(`${path}: the device is lost`);
        throw error;
      } finally {
        request.abort = null;
      }
      if (cancelled()) {
        settle();
        if (!request.unmapped && native != null && !this._destroyed && typeof backend.bufferUnmap === 'function') {
          request.unmapped = true;
          try {
            backend.bufferUnmap(native, this);
          } catch {
            // Cancellation already aborts the mapping call.
          }
        }
        throw abortError(`${path}: mapping was cancelled before it resolved`);
      }
      this._pendingMap = null;
      this._mapState = 'mapped';
      this._mappedRange = { offset, size: rangeSize };
      this._returnedRanges = [];
    }

    _trackMappedBuffer() {
      const device = this._resourceOwner;
      if (device && !this._mappedRef && typeof WeakRef === 'function') {
        this._mappedRef = new WeakRef(this);
        (device._mappedBuffers ??= new Set()).add(this._mappedRef);
      }
    }

    _untrackMappedBuffer() {
      if (this._mappedRef && (this._returnedRanges?.length ?? 0) === 0 && !this._pendingMap) {
        this._resourceOwner?._mappedBuffers?.delete(this._mappedRef);
        this._mappedRef = null;
      }
    }

    // Track returned ranges so GPUDevice.destroy() detaches them before the mapping memory goes.
    _recordReturnedRange(offset, size, data) {
      if (data instanceof ArrayBuffer) refuseTransfer(data);
      const range = { offset, size, data };
      (this._returnedRanges ??= []).push(range);
      this._trackMappedBuffer();
      return range;
    }

    // Where the app can still reach memory that the backend lent, that memory has to stay: isHeld.
    _detachRanges() {
      const isLent = backend.lendsMappedMemory?.(this) === true;
      for (const { size, data } of this._returnedRanges ?? []) {
        if (!(data instanceof ArrayBuffer)) continue;
        const isMoved = size > 0 && data.byteLength === 0;
        if (isMoved || !(backend.bufferDetachRange?.(data) || detachArrayBuffer(data))) this._mapCell.isHeld ||= isLent;
      }
      this._returnedRanges = [];
    }

    // Unmap and destroy cancel a pending map and detach every ArrayBuffer
    // getMappedRange returned (https://gpuweb.github.io/gpuweb/#abstract-opdef-unmap).
    _endMapping() {
      const pending = this._pendingMap;
      this._pendingMap = null;
      this._mappedRange = null;
      if (this._lostDeviceMapping != null) {
        this._lostDeviceMapping = null;
        collectedHostRefs.unregister(this._mappedRef);
        const refs = hostRanges.get(this._resourceOwner);
        for (const { ref } of this._returnedRanges ?? []) detachHostRange(refs, ref);
        this._returnedRanges = [];
      } else {
        this._detachRanges();
      }
      this._untrackMappedBuffer();
      pending?.abort?.(abortError('GPUBuffer.mapAsync: mapping was cancelled before it resolved'));
    }

    // https://gpuweb.github.io/gpuweb/#dom-gpubuffer-getmappedrange: an
    // OperationError unless the buffer is mapped and the range is aligned,
    // inside the mapped range and disjoint from every range already returned.
    getMappedRange(offset = 0, size) {
      const path = 'GPUBuffer.getMappedRange';
      assertIntegerInRange(offset, path, 'offset', { min: 0 });
      const rangeSize = size === undefined ? Math.max(0, this.size - offset) : size;
      assertIntegerInRange(rangeSize, path, 'size', { min: 0 });
      const hostMapping = lostDeviceMapping(this);
      if (hostMapping !== null) {
        if (offset + rangeSize > this.size) {
          throw operationError(`${path}: mapped range ${offset}+${rangeSize} exceeds buffer size ${this.size}`);
        }
        const data = hostMapping.slice(offset, offset + rangeSize);
        const range = this._recordReturnedRange(offset, rangeSize, data);
        const device = this._resourceOwner;
        let refs = hostRanges.get(device);
        if (!refs) {
          refs = new Set();
          hostRanges.set(device, refs);
        }
        range.ref = trackHostObject(refs, data);
        return data;
      }
      if (this._destroyed) throw operationError(`${path}: buffer was destroyed`);
      if (this._mapState !== 'mapped') throw operationError(`${path}: buffer is not mapped`);
      const mapped = this._mappedRange ?? { offset: 0, size: this.size };
      if (offset % 8 !== 0) throw operationError(`${path}: offset must be a multiple of 8`);
      if (rangeSize % 4 !== 0) throw operationError(`${path}: size must be a multiple of 4`);
      if (offset < mapped.offset || offset + rangeSize > mapped.offset + mapped.size) {
        throw operationError(`${path}: range ${offset}+${rangeSize} is outside the mapped range ${mapped.offset}+${mapped.size}`);
      }
      const returned = this._returnedRanges ?? (this._returnedRanges = []);
      for (const range of returned) {
        if (offset < range.offset + range.size && range.offset < offset + rangeSize) {
          throw operationError(`${path}: range ${offset}+${rangeSize} overlaps a range already returned`);
        }
      }
      const native = bufferMappingNative(this, path);
      const data = backend.bufferGetMappedRange(this, native, offset, rangeSize);
      this._recordReturnedRange(offset, rangeSize, data);
      return data;
    }

    _readCopy(offset = 0, size = Math.max(0, this.size - offset)) {
      const native = assertLiveResource(this, 'GPUBuffer._readCopy', 'GPUBuffer');
      assertIntegerInRange(offset, 'GPUBuffer._readCopy', 'offset', { min: 0 });
      assertIntegerInRange(size, 'GPUBuffer._readCopy', 'size', { min: 0 });
      if (offset + size > this.size) {
        failValidation('GPUBuffer._readCopy', `mapped range ${offset}+${size} exceeds buffer size ${this.size}`);
      }
      if (typeof backend.bufferReadCopy === 'function') {
        return backend.bufferReadCopy(this, native, offset, size);
      }
      return backend.bufferGetMappedRange(this, native, offset, size).slice(0);
    }

    assertMappedPrefixF32(expected, count) {
      const native = assertLiveResource(this, 'GPUBuffer.assertMappedPrefixF32', 'GPUBuffer');
      assertIntegerInRange(count, 'GPUBuffer.assertMappedPrefixF32', 'count', { min: 0, max: UINT32_MAX });
      if (Array.isArray(expected)) {
        if (expected.length < count) {
          failValidation('GPUBuffer.assertMappedPrefixF32', `expected array must contain at least ${count} values`);
        }
        const actual = new Float32Array(this.getMappedRange(0, count * Float32Array.BYTES_PER_ELEMENT));
        for (let index = 0; index < count; index += 1) {
          if (actual[index] !== expected[index]) {
            failValidation(
              'GPUBuffer.assertMappedPrefixF32',
              `expected readback[${index}] === ${expected[index]}, got ${actual[index]}`,
            );
          }
        }
        return;
      }
      if (typeof expected !== 'number') {
        failValidation('GPUBuffer.assertMappedPrefixF32', 'expected must be a number or array of numbers');
      }
      if (typeof backend.bufferAssertMappedPrefixF32 === 'function') {
        return backend.bufferAssertMappedPrefixF32(this, native, expected, count);
      }
      const actual = new Float32Array(this.getMappedRange(0, count * Float32Array.BYTES_PER_ELEMENT));
      for (let index = 0; index < count; index += 1) {
        if (actual[index] !== expected) {
          failValidation(
            'GPUBuffer.assertMappedPrefixF32',
            `expected readback[${index}] === ${expected}, got ${actual[index]}`,
          );
        }
      }
    }

    _mapReadCopyUnmap(mode, offset = 0, size = Math.max(0, this.size - offset)) {
      const native = assertLiveResource(this, 'GPUBuffer._mapReadCopyUnmap', 'GPUBuffer');
      if (this._mapCell.isHeld) failValidation('GPUBuffer._mapReadCopyUnmap', HELD_MESSAGE);
      if (typeof backend.bufferMapReadCopyUnmap === 'function') {
        return backend.bufferMapReadCopyUnmap(this, native, mode, offset, size);
      }
      return null;
    }

    unmap() {
      if (this._lostDeviceMapping != null || this._destroyed || this._native == null || isDeviceLost(this._resourceOwner)) {
        this._endMapping();
        this._mapState = 'unmapped';
        return;
      }
      if (this._pendingMap) this._pendingMap.unmapped = true;
      // The app can transfer a range away. What it wrote there is lost, and the other ranges still count.
      const written = this._mappedWriteRanges ?? [];
      const present = written.filter(({ buf, size }) => buf.byteLength >= size);
      if (present.length < written.length) this._mappedWriteRanges = present;
      if (backend.lendsMappedMemory?.(this)) this._detachRanges();
      if (this._mapCell.isHeld) {
        if (this._mapState === 'mapped') reportValidationError(this._resourceOwner, `GPUBuffer.unmap: ${HELD_MESSAGE}`);
      } else {
        backend.bufferUnmap(bufferMappingNative(this, 'GPUBuffer.unmap'), this);
      }
      this._endMapping();
      this._mapState = 'unmapped';
      if (present.length < written.length) {
        reportValidationError(this._resourceOwner, 'GPUBuffer.unmap: a mapped range was transferred away, so what was written to it is lost');
      }
    }

    destroy() {
      this._endMapping();
      this._mapState = 'unmapped';
      destroyResource(this, (native) => {
        if (!this._mapCell.isHeld) backend.bufferDestroy(native, this);
      });
    }
  }

  // One valid command buffer of this live device on a live queue: submit has
  // nothing to report (submitCommandBuffers would take the same backend call),
  // so the per-frame path skips the general checks.
  function isPlainQueueSubmission(queue, buffer) {
    const device = queue._device;
    return device != null && device._destroyed !== true && (device._lostInfo ?? null) === null
      && queue._native != null && queue._destroyed === false && queue._invalid === false
      && buffer != null && typeof buffer === 'object' && buffer._invalid === false
      && buffer._submitError == null && buffer._submitted !== true && buffer._resourceOwner === device;
  }

  function submitCommandBuffers(queue, commandBuffers) {
    const buffers = assertArray(commandBuffers, 'GPUQueue.submit', 'commandBuffers');
    if (isDeviceLost(queue._device)) {
      for (const buffer of buffers) {
        if (buffer && typeof buffer === 'object') buffer._submitted = true;
      }
      return;
    }
    const native = assertLiveResource(queue, 'GPUQueue.submit', 'GPUQueue');
    if (buffers.length === 0) {
      return;
    }
    const invalid = buffers.find(isInvalidResource);
    // A command buffer that names a destroyed texture fails here (WebGPU
    // validates destroyed resources at submit).
    const destroyedUse = buffers.find((buffer) => buffer?._submitError != null);
    // A submitted command buffer is invalid, and one submit names each
    // command buffer once (https://gpuweb.github.io/gpuweb/#dom-gpuqueue-submit).
    const resubmitted = buffers.findIndex((buffer) => buffer?._submitted === true);
    const foreign = buffers.findIndex((buffer) => buffer?._resourceOwner?._resourceLabel === 'GPUDevice'
      && buffer._resourceOwner !== queue._device);
    const duplicated = new Set(buffers).size !== buffers.length;
    if (invalid !== undefined || destroyedUse !== undefined || resubmitted >= 0 || duplicated || foreign >= 0) {
      // A failed submit still consumes every command buffer it names.
      for (const buffer of buffers) {
        if (buffer?._submitted !== true) buffer?.destroy?.();
        if (buffer && typeof buffer === 'object') buffer._submitted = true;
      }
      if (invalid !== undefined) reportInvalidUse(queue._device, 'GPUQueue.submit', invalid);
      else if (resubmitted >= 0) reportValidationError(queue._device, `GPUQueue.submit: commandBuffers[${resubmitted}] was already submitted`);
      else if (duplicated) reportValidationError(queue._device, 'GPUQueue.submit: commandBuffers names a command buffer more than once');
      else if (foreign >= 0) reportValidationError(queue._device, `GPUQueue.submit: commandBuffers[${foreign}] belongs to a different device`);
      else reportValidationError(queue._device, `GPUQueue.submit: ${destroyedUse._submitError}`);
      return;
    }
    return backend.queueSubmit(queue, native, buffers);
  }

  class DoeGPUQueue {
    constructor(native, instance, device) {
      this._native = native;
      this._instance = instance;
      this._device = device;
      this.label = '';
      initResource(this, 'GPUQueue', device);
      if (backend.initQueueState) {
        backend.initQueueState(this);
      }
      if (typeof backend.queueWriteBufferBatch === 'function') {
        Object.defineProperty(this, '__doeWriteBufferBatch', {
          value: (entries) => {
            const queueNative = assertLiveResource(this, 'GPUQueue.__doeWriteBufferBatch', 'GPUQueue');
            const normalized = assertArray(entries, 'GPUQueue.__doeWriteBufferBatch', 'entries')
              .map((entry, index) => {
                const item = normalizeWriteBufferBatchEntry(entry, index);
                return {
                  bufferNative: assertLiveResource(
                    item.buffer,
                    `GPUQueue.__doeWriteBufferBatch.entries[${index}]`,
                    'GPUBuffer',
                  ),
                  bufferOffset: item.bufferOffset,
                  view: item.view,
                };
              });
            return backend.queueWriteBufferBatch(this, queueNative, normalized);
          },
        });
      }
    }

    hasPendingSubmissions() {
      assertLiveResource(this, 'GPUQueue.hasPendingSubmissions', 'GPUQueue');
      return backend.queueHasPendingSubmissions(this);
    }

    markSubmittedWorkDone() {
      assertLiveResource(this, 'GPUQueue.markSubmittedWorkDone', 'GPUQueue');
      backend.queueMarkSubmittedWorkDone(this);
    }

    submit(commandBuffers) {
      if (Array.isArray(commandBuffers) && commandBuffers.length === 1
        && isPlainQueueSubmission(this, commandBuffers[0])) {
        return backend.queueSubmit(this, this._native, commandBuffers);
      }
      return submitCommandBuffers(this, commandBuffers);
    }

    writeBuffer(buffer, bufferOffset, data, dataOffset = 0, size) {
      if (isDeviceLost(this._device)) {
        return;
      }
      const native = assertLiveResource(this, 'GPUQueue.writeBuffer', 'GPUQueue');
      if (isInvalidResource(buffer)) {
        reportInvalidUse(this._device, 'GPUQueue.writeBuffer', buffer);
        return;
      }
      assertIntegerInRange(bufferOffset, 'GPUQueue.writeBuffer', 'bufferOffset', { min: 0 });
      const view = fastDefaultWriteBufferView(data, dataOffset, size)
        ?? validateWriteBufferInput(data, dataOffset, size, 'GPUQueue.writeBuffer');
      // The written byte size is a multiple of 4 (content timeline).
      if (view.byteLength % 4 !== 0) {
        throw operationError(`GPUQueue.writeBuffer: data byte size ${view.byteLength} must be a multiple of 4`);
      }
      if (buffer?._resourceLabel === 'GPUBuffer' && buffer._destroyed) {
        reportValidationError(this._device, 'GPUQueue.writeBuffer: buffer was destroyed');
        return;
      }
      const bufferNative = assertLiveResource(buffer, 'GPUQueue.writeBuffer', 'GPUBuffer');
      if (bufferOffset + view.byteLength > buffer.size) {
        reportValidationError(this._device, `GPUQueue.writeBuffer: write range ${bufferOffset}+${view.byteLength} exceeds buffer size ${buffer.size}`);
        return;
      }
      return backend.queueWriteBuffer(this, native, bufferNative, bufferOffset, view);
    }

    writeTexture(destination, data, dataLayout, size) {
      if (isDeviceLost(this._device)) {
        return;
      }
      const native = assertLiveResource(this, 'GPUQueue.writeTexture', 'GPUQueue');
      const destinationObject = assertObject(destination, 'GPUQueue.writeTexture', 'destination');
      const layoutObject = assertObject(dataLayout, 'GPUQueue.writeTexture', 'dataLayout');
      const sizeObject = normalizeExtent3D(size, 'GPUQueue.writeTexture', 'size');
      const view = validateWriteBufferInput(data, 0, undefined, 'GPUQueue.writeTexture');
      if (isInvalidResource(destinationObject.texture)) {
        reportInvalidUse(this._device, 'GPUQueue.writeTexture', destinationObject.texture);
        return;
      }
      if (destinationObject.texture?._resourceLabel === 'GPUTexture' && destinationObject.texture._destroyed) {
        reportValidationError(this._device, 'GPUQueue.writeTexture: destination.texture was destroyed');
        return;
      }
      return backend.queueWriteTexture(
        this,
        native,
        {
          texture: assertLiveResource(destinationObject.texture, 'GPUQueue.writeTexture', 'GPUTexture'),
          mipLevel: destinationObject.mipLevel ?? 0,
          origin: normalizeOrigin3D(destinationObject.origin, 'GPUQueue.writeTexture', 'destination.origin'),
          aspect: destinationObject.aspect,
        },
        view,
        {
          offset: layoutObject.offset ?? 0,
          bytesPerRow: layoutObject.bytesPerRow,
          rowsPerImage: layoutObject.rowsPerImage,
        },
        {
          width: sizeObject.width,
          height: sizeObject.height,
          depthOrArrayLayers: sizeObject.depthOrArrayLayers ?? 1,
        },
      );
    }

    async onSubmittedWorkDone() {
      const { earlier, end } = openQueueWait(this._device);
      try {
        await this._waitForSubmissions();
      } catch (error) {
        // The work of a lost device counts as done.
        if (!await hasBeenLost(this._device)) throw error;
      } finally {
        await earlier;
        end();
      }
    }

    async _waitForSubmissions() {
      if (isDeviceLost(this._device)) return;
      const native = assertLiveResource(this, 'GPUQueue.onSubmittedWorkDone', 'GPUQueue');
      if (!this.hasPendingSubmissions()) return;
      // A backend that resolves to a serial has already marked exactly the
      // submissions it waited for; later submissions remain pending.
      const coveredSerial = await backend.queueOnSubmittedWorkDone(this, native);
      if (!this._device?._destroyed && coveredSerial === undefined) this.markSubmittedWorkDone();
    }

    copyExternalImageToTexture(source, destination, copySize) {
      if (isDeviceLost(this._device)) {
        return;
      }
      const native = assertLiveResource(this, 'GPUQueue.copyExternalImageToTexture', 'GPUQueue');
      const sourceObject = assertObject(source, 'GPUQueue.copyExternalImageToTexture', 'source');
      const destinationObject = assertObject(destination, 'GPUQueue.copyExternalImageToTexture', 'destination');
      const sizeObject = assertObject(copySize, 'GPUQueue.copyExternalImageToTexture', 'copySize');
      if (typeof backend.queueCopyExternalImageToTexture !== 'function') {
        failValidation(
          'GPUQueue.copyExternalImageToTexture',
          'copyExternalImageToTexture is not supported on this package surface',
        );
      }
      if (sourceObject.source == null) {
        failValidation('GPUQueue.copyExternalImageToTexture', 'source.source is required');
      }
      const texture = assertLiveResource(
        destinationObject.texture,
        'GPUQueue.copyExternalImageToTexture',
        'GPUTexture',
      );
      const normalizedSource = {
        ...sourceObject,
        origin: normalizeOrigin2DForExternalCopy(
          sourceObject.origin,
          'GPUQueue.copyExternalImageToTexture(source.origin)',
        ),
      };
      const normalizedDestination = {
        ...destinationObject,
        texture,
        mipLevel: assertIntegerInRange(
          destinationObject.mipLevel ?? 0,
          'GPUQueue.copyExternalImageToTexture',
          'destination.mipLevel',
          { min: 0, max: UINT32_MAX },
        ),
        origin: normalizeOrigin3DForExternalCopy(
          destinationObject.origin,
          'GPUQueue.copyExternalImageToTexture(destination.origin)',
        ),
      };
      if (sourceObject.flipY !== undefined) {
        normalizedSource.flipY = assertBoolean(
          sourceObject.flipY,
          'GPUQueue.copyExternalImageToTexture',
          'source.flipY',
        );
      }
      if (destinationObject.premultipliedAlpha !== undefined) {
        normalizedDestination.premultipliedAlpha = assertBoolean(
          destinationObject.premultipliedAlpha,
          'GPUQueue.copyExternalImageToTexture',
          'destination.premultipliedAlpha',
        );
      }
      if (destinationObject.colorSpace !== undefined) {
        assertNonEmptyString(
          destinationObject.colorSpace,
          'GPUQueue.copyExternalImageToTexture',
          'destination.colorSpace',
        );
      }
      const normalizedSize = {
        width: assertIntegerInRange(sizeObject.width, 'GPUQueue.copyExternalImageToTexture', 'copySize.width', { min: 1, max: UINT32_MAX }),
        height: assertIntegerInRange(sizeObject.height, 'GPUQueue.copyExternalImageToTexture', 'copySize.height', { min: 1, max: UINT32_MAX }),
        depthOrArrayLayers: assertIntegerInRange(
          sizeObject.depthOrArrayLayers ?? 1,
          'GPUQueue.copyExternalImageToTexture',
          'copySize.depthOrArrayLayers',
          { min: 1, max: UINT32_MAX },
        ),
      };
      return backend.queueCopyExternalImageToTexture(
        this,
        native,
        normalizedSource,
        normalizedDestination,
        normalizedSize,
      );
    }
  }

  class DoeGPUTexture {
    constructor(native, owner, meta) {
      this._native = native;
      this.width = meta?.width ?? 1;
      this.height = meta?.height ?? 1;
      this.depthOrArrayLayers = meta?.depthOrArrayLayers ?? 1;
      this.mipLevelCount = meta?.mipLevelCount ?? 1;
      this.sampleCount = meta?.sampleCount ?? 1;
      this.dimension = meta?.dimension ?? '2d';
      this.format = meta?.format ?? 'rgba8unorm';
      this.usage = meta?.usage ?? 0;
      this.textureBindingViewDimension = undefined; // Only a compatibility-mode device has one; every device here is core.
      this.viewFormats = Array.isArray(meta?.viewFormats) ? meta.viewFormats : [];
      this._externallyOwned = meta?.externallyOwned === true;
      this.label = '';
      initResource(this, 'GPUTexture', owner);
      if (backend.initTextureState) {
        backend.initTextureState(this);
      }
      // A texture collected without destroy() drops its native reference; a
      // canvas owns the native of its current texture.
      if (!this._externallyOwned) releaseWhenCollected(this, native, backend.textureRelease);
    }

    createView(descriptor) {
      return createReportingErrors(
        this._resourceOwner,
        'GPUTexture.createView',
        () => this._createViewOrNull(descriptor),
        () => markInvalid(new DoeGPUTextureView(null, this), labelOf(descriptor)),
      );
    }

    _createViewOrNull(descriptor) {
      // A destroyed texture still makes views (WebGPU): it has no native
      // handle, so the view has none either and any submission using it fails.
      const destroyed = this._destroyed && !this._invalid;
      const texture = destroyed ? null : assertLiveResource(this, 'GPUTexture.createView', 'GPUTexture');
      const features = this._resourceOwner?.features ?? this._features ?? null;
      const viewDescriptor = descriptor == null ? {} : assertObject(descriptor, 'GPUTexture.createView', 'descriptor');
      const baseMipLevel = assertIntegerInRange(viewDescriptor.baseMipLevel ?? 0, 'GPUTexture.createView', 'descriptor.baseMipLevel', { min: 0, max: UINT32_MAX });
      const baseArrayLayer = assertIntegerInRange(viewDescriptor.baseArrayLayer ?? 0, 'GPUTexture.createView', 'descriptor.baseArrayLayer', { min: 0, max: UINT32_MAX });
      const mipLevelCount = assertIntegerInRange(viewDescriptor.mipLevelCount ?? Math.max(1, this.mipLevelCount - baseMipLevel), 'GPUTexture.createView', 'descriptor.mipLevelCount', { min: 1, max: UINT32_MAX });
      // https://gpuweb.github.io/gpuweb/#abstract-opdef-resolving-gputextureviewdescriptor-defaults
      const aspect = viewDescriptor.aspect ?? 'all';
      const aspectFormat = textureAspectFormat(this.format, aspect);
      const dimension = viewDescriptor.dimension ??
        (this.dimension === '2d' && this.depthOrArrayLayers > 1 ? '2d-array' : this.dimension);
      const defaultArrayLayerCount = dimension === '2d-array' || dimension === 'cube-array'
        ? Math.max(1, this.depthOrArrayLayers - baseArrayLayer)
        : (dimension === 'cube' ? 6 : 1);
      const arrayLayerCount = assertIntegerInRange(viewDescriptor.arrayLayerCount ?? defaultArrayLayerCount, 'GPUTexture.createView', 'descriptor.arrayLayerCount', { min: 1, max: UINT32_MAX });
      // A feature-gated view format throws TypeError before any compatibility check.
      if (viewDescriptor.format !== undefined) {
        normalizeTextureFormat(viewDescriptor.format, 'GPUTexture.createView', 'descriptor.format', features);
      }
      const format = viewDescriptor.format ?? aspectFormat ?? this.format;
      if (aspect === 'all' ? format !== this.format && !this.viewFormats.includes(format) : format !== aspectFormat) {
        failValidation('GPUTexture.createView', aspect === 'all'
          ? 'descriptor.format must match texture.format or one of texture.viewFormats'
          : `descriptor.format must be the ${aspect} format of ${this.format}`);
      }
      // swizzle is a WebIDL DOMString (1111 converts to "1111"); a value outside
      // the four-character [rgba01] grammar is a content-timeline TypeError.
      const swizzle = viewDescriptor.swizzle === undefined ? undefined : String(viewDescriptor.swizzle);
      if (swizzle !== undefined && !/^[rgba01]{4}$/.test(swizzle)) {
        throw new TypeError('GPUTexture.createView: descriptor.swizzle must be a 4-character string using r, g, b, a, 0, or 1');
      }
      const normalizedDescriptor = normalizeTextureViewDescriptor({
        ...viewDescriptor,
        ...(swizzle === undefined ? {} : { swizzle }),
        format,
        dimension,
        baseMipLevel,
        mipLevelCount,
        baseArrayLayer,
        arrayLayerCount,
        aspect,
        usage: viewDescriptor.usage ?? this.usage,
      }, this, features, 'GPUTexture.createView');
      const view = destroyed ? null : backend.textureCreateView(this, texture, normalizedDescriptor);
      if (view === null && !destroyed) {
        return null;
      }
      const tv = new DoeGPUTextureView(view, this);
      tv._dimension = dimension;
      if (destroyed) tv._textureDestroyed = true;
      // A canvas texture invalidates its views when the frame ends; other
      // textures hold no reference to their views, which stay collectable.
      if (this._externallyOwned) {
        if (!this._childViews) {
          this._childViews = new Set();
        }
        this._childViews.add(tv);
      }
      tv.label = normalizedDescriptor.label ?? '';
      return tv;
    }

    destroy() {
      destroyResource(this, (native) => backend.textureDestroy(native, this));
    }
  }

  // Views, samplers, render pipelines, shader modules and query sets have no
  // (or a non-releasing) destroy(): a collected one drops its native reference.
  // Native owners retain what they record or bind, so a collected object never
  // frees state a bind group, pass or command buffer still uses.
  class DoeGPUTextureView {
    constructor(native, owner) {
      this._native = native;
      this.label = '';
      initResource(this, 'GPUTextureView', owner);
      releaseWhenCollected(this, native, backend.textureViewRelease);
    }
  }

  class DoeGPUSampler {
    constructor(native, owner) {
      this._native = native;
      this.label = '';
      initResource(this, 'GPUSampler', owner);
      releaseWhenCollected(this, native, backend.samplerRelease);
    }
  }

  // getBindGroupLayout on an invalid pipeline, or past maxBindGroups, is a
  // validation error that returns an invalid layout.
  const KEPT_BY_PIPELINE = { _collectedRelease: { value: null } }; // So that releasing the object leaves the layout alone.

  function pipelineBindGroupLayout(pipeline, index, label) {
    const path = `${label}.getBindGroupLayout`;
    const device = pipeline._device;
    return createReportingErrors(device, path, () => {
      assertLiveResource(pipeline, path, label);
      assertIntegerInRange(index, path, 'index', { min: 0, max: UINT32_MAX });
      const maxBindGroups = device?.limits?.maxBindGroups ?? WEBGPU_DEFAULT_LIMITS.maxBindGroups;
      if (index >= maxBindGroups) {
        failValidation(path, `index ${index} is not below device.limits.maxBindGroups (${maxBindGroups})`);
      }
      // Each call returns a new JS object (with its own label and expandos)
      // for the pipeline's one layout; it inherits that layout's native.
      const layout = pipeline._getBindGroupLayoutOrNull(index);
      if (layout === null || typeof layout !== 'object') return layout;
      const wrapper = Object.create(layout, KEPT_BY_PIPELINE);
      wrapper.label = layout.label ?? '';
      return wrapper;
    }, () => markInvalid(new DoeGPUBindGroupLayout(null, device)));
  }

  class DoeGPURenderPipeline {
    constructor(native, owner, explicitLayout, autoLayoutEntriesByGroup) {
      this._native = native;
      this._device = owner;
      this._explicitLayout = explicitLayout;
      this._autoLayoutEntriesByGroup = autoLayoutEntriesByGroup;
      this._cachedLayouts = new Map();
      this.label = '';
      initResource(this, 'GPURenderPipeline', owner);
      releaseWhenCollected(this, native, backend.renderPipelineRelease);
    }

    getBindGroupLayout(index) {
      return pipelineBindGroupLayout(this, index, 'GPURenderPipeline');
    }

    _getBindGroupLayoutOrNull(index) {
      if (this._cachedLayouts.has(index)) {
        return this._cachedLayouts.get(index);
      }
      // The provider's own layout comes first: its default layout follows the
      // entry points' shader types. A provider that reports none (null) gets
      // a layout built from module reflection, adopted by this pipeline.
      let layout = backend.renderPipelineGetBindGroupLayout(this, index, classes);
      if (layout == null && this._autoLayoutEntriesByGroup) {
        const entries = this._autoLayoutEntriesByGroup.get(index) ?? [];
        layout = this._device.createBindGroupLayout({ entries });
        if (typeof backend.pipelineAdoptAutoBindGroupLayout === 'function') {
          backend.pipelineAdoptAutoBindGroupLayout(this, true, index, layout);
        }
      }
      if (layout == null) {
        throw new Error('[doe-gpu] renderPipelineGetBindGroupLayout failed');
      }
      this._cachedLayouts.set(index, layout);
      return layout;
    }
  }

  class DoeGPUShaderModule {
    constructor(native, code, owner) {
      this._native = native;
      this._code = code;
      this.label = '';
      initResource(this, 'GPUShaderModule', owner);
      releaseWhenCollected(this, native, backend.shaderModuleDestroy);
    }

    // Compilation info stays available for a module the provider rejected.
    async getCompilationInfo() {
      if (this._native == null && this._invalid) {
        return compilationInfoObject(null);
      }
      const native = this._invalid ? this._native : assertLiveResource(this, 'GPUShaderModule.getCompilationInfo', 'GPUShaderModule');
      if (typeof backend.shaderModuleGetCompilationInfo === 'function') {
        return compilationInfoObject(await backend.shaderModuleGetCompilationInfo(this, native));
      }
      return compilationInfoObject(null);
    }

    destroy() {
      if (typeof backend.shaderModuleDestroy !== 'function') {
        return;
      }
      destroyResource(this, (native) => backend.shaderModuleDestroy(native, this));
    }
  }

  class DoeGPUComputePipeline {
    constructor(native, device, explicitLayout, autoLayoutEntriesByGroup) {
      this._native = native;
      this._device = device;
      this._explicitLayout = explicitLayout;
      this._autoLayoutEntriesByGroup = autoLayoutEntriesByGroup;
      this._cachedLayouts = new Map();
      this.label = '';
      initResource(this, 'GPUComputePipeline', device, backend.computePipelineRelease);
    }

    getBindGroupLayout(index) {
      return pipelineBindGroupLayout(this, index, 'GPUComputePipeline');
    }

    _getBindGroupLayoutOrNull(index) {
      if (this._cachedLayouts.has(index)) {
        return this._cachedLayouts.get(index);
      }
      const layout = backend.computePipelineGetBindGroupLayout(this, index, classes);
      this._cachedLayouts.set(index, layout);
      return layout;
    }
  }

  class DoeGPUBindGroupLayout {
    constructor(native, owner) {
      this._native = native;
      this.label = '';
      initResource(this, 'GPUBindGroupLayout', owner, backend.bindGroupLayoutRelease);
    }
  }

  class DoeGPUBindGroup {
    // Often made for every dispatch: see WRAPPER_INTERNAL_FIELDS for why these are private.
    #record;
    #resourceOwner;
    get _native() { return this.#record.native; }
    set _native(value) { this.#record.native = value; }
    get _collectedRelease() { return this.#record; }
    get _resourceOwner() { return this.#resourceOwner; }
    set _resourceOwner(value) { this.#resourceOwner = value; }

    constructor(native, owner) {
      this.label = '';
      initResource(this, 'GPUBindGroup', owner);
      this.#record = ownNative(this, native, backend.bindGroupRelease, owner);
    }
  }

  class DoeGPUPipelineLayout {
    constructor(native, owner) {
      this._native = native;
      this.label = '';
      initResource(this, 'GPUPipelineLayout', owner, backend.pipelineLayoutRelease);
    }
  }

  class DoeGPUQuerySet {
    constructor(native, type, count, owner) {
      this._native = native;
      this.type = type;
      this.count = count;
      this.label = '';
      initResource(this, 'GPUQuerySet', owner);
      // No query-set release export exists; destroy() also releases.
      releaseWhenCollected(this, native, backend.querySetDestroy);
    }

    destroy() {
      destroyResource(this, (native) => backend.querySetDestroy(native));
    }
  }

  class DoeGPUDevice {
    constructor(native, instance, inheritedLimits = null, inheritedFeatures = null) {
      this._native = native;
      this._instance = instance;
      this._adapter = null;
      this._adapterInfo = null;
      this._features = inheritedFeatures ?? null;
      this._limits = inheritedLimits ?? null;
      this._onuncapturederror = null;
      this._eventListeners = new Map();
      this._errorScopes = [];
      this._errorScopeDepth = 0;
      this.label = '';
      initResource(this, 'GPUDevice');
      createDeviceLostState(this);
      if (typeof backend.initDeviceState === 'function') {
        backend.initDeviceState(this);
      }
      this.queue = new DoeGPUQueue(backend.deviceGetQueue(native), instance, this);
    }

    get limits() {
      if (this._limits === null) {
        this._limits = backend.deviceLimits(assertLiveResource(this, 'GPUDevice.limits', 'GPUDevice'));
      }
      return this._limits;
    }

    get features() {
      if (this._features === null) {
        this._features = backend.deviceFeatures(assertLiveResource(this, 'GPUDevice.features', 'GPUDevice'));
      }
      return this._features;
    }

    addEventListener(type, listener, options) {
      addDeviceEventListener(this, type, listener, options);
    }

    removeEventListener(type, listener) {
      removeDeviceEventListener(this, type, listener);
    }

    // Delivers the provider errors logged since the last take, in order.
    _drainProviderErrors() {
      if (this._providerErrorLog !== true || this._native == null) {
        return;
      }
      const mark = backend.providerErrorMark();
      if (mark === this._providerErrorSeen) {
        return;
      }
      this._providerErrorSeen = mark;
      for (const error of backend.deviceTakeProviderErrors(this)) {
        deliverDeviceError(this, error.type, error);
      }
    }

    // Takes, without delivering, what the provider reported since `mark`
    // (a providerErrorMark() read right after a drain).
    _takeProviderErrorsSince(mark) {
      if (this._native == null) {
        return [];
      }
      const now = backend.providerErrorMark();
      if (now === mark) {
        return [];
      }
      this._providerErrorSeen = now;
      return backend.deviceTakeProviderErrors(this);
    }

    _collectErrors(run) {
      this._drainProviderErrors();
      const mark = this._providerErrorLog === true ? backend.providerErrorMark() : null;
      const outer = this._errorCollection;
      const collected = [];
      this._errorCollection = collected;
      let result;
      let runFailed = false;
      try {
        result = run();
      } catch (error) {
        runFailed = true;
        throw error;
      } finally {
        try {
          if (mark !== null) {
            for (const error of this._takeProviderErrorsSince(mark)) {
              collected.push({ filter: error.type, error });
            }
          }
        } catch (collectError) {
          if (!runFailed) throw collectError;
        } finally {
          this._errorCollection = outer;
        }
      }
      return { result, errors: collected };
    }

    get lost() {
      if (typeof backend.deviceGetLost === 'function' && !this._destroyed) {
        const native = assertLiveResource(this, 'GPUDevice.lost', 'GPUDevice');
        return backend.deviceGetLost(this, native);
      }
      createDeviceLostState(this);
      return this._lost;
    }

    get adapterInfo() {
      if (this._adapterInfo != null) {
        return this._adapterInfo;
      }
      if (this._adapter?.info) {
        this._adapterInfo = adapterInfoObject({ ...this._adapter.info });
        return this._adapterInfo;
      }
      if (typeof backend.deviceGetAdapterInfo === 'function') {
        const native = assertLiveResource(this, 'GPUDevice.adapterInfo', 'GPUDevice');
        this._adapterInfo = adapterInfoObject(backend.deviceGetAdapterInfo(this, native));
        return this._adapterInfo;
      }
      this._adapterInfo = adapterInfoObject(EMPTY_ADAPTER_INFO);
      return this._adapterInfo;
    }

    // A device-timeline validation error the package detects itself: the
    // innermost validation scope captures it, or it is uncaptured.
    _reportValidationError(message) {
      captureDeviceError(this, 'validation', new GPUValidationError(message));
    }

    pushErrorScope(filter) {
      const encodedFilter = normalizeErrorFilter(filter, 'GPUDevice.pushErrorScope');
      if (isDeviceLost(this)) {
        this._errorScopes.push({ filter, error: null });
        this._errorScopeDepth = this._errorScopes.length;
        return;
      }
      const native = assertLiveResource(this, 'GPUDevice.pushErrorScope', 'GPUDevice');
      if (this._providerErrorLog === true) {
        this._drainProviderErrors();
      } else if (typeof backend.devicePushErrorScope === 'function') {
        backend.devicePushErrorScope(this, native, filter, encodedFilter);
      }
      this._errorScopes.push({ filter, error: null });
      this._errorScopeDepth = this._errorScopes.length;
    }

    // A lost device resolves every pop with null, even past the stack.
    popErrorScope() {
      if (isDeviceLost(this)) {
        this._errorScopes.pop();
        this._errorScopeDepth = this._errorScopes.length;
        return Promise.resolve(null);
      }
      const native = assertLiveResource(this, 'GPUDevice.popErrorScope', 'GPUDevice');
      if (!Array.isArray(this._errorScopes) || this._errorScopes.length <= 0) {
        return Promise.reject(operationError('GPUDevice.popErrorScope: no active error scope'));
      }
      if (this._providerErrorLog === true) {
        this._drainProviderErrors();
        const scope = this._errorScopes.pop();
        this._errorScopeDepth = this._errorScopes.length;
        return Promise.resolve(scope.error);
      }
      const scope = this._errorScopes.pop();
      this._errorScopeDepth = this._errorScopes.length;
      const nativePop = typeof backend.devicePopErrorScope === 'function'
        ? backend.devicePopErrorScope(this, native)
        : Promise.resolve(null);
      return Promise.resolve(nativePop).then(nativeError => scope.error ?? nativeError ?? null);
    }

    get onuncapturederror() {
      if (!this._destroyed && typeof backend.deviceGetOnUncapturedError === 'function') {
        const native = assertLiveResource(this, 'GPUDevice.onuncapturederror', 'GPUDevice');
        return backend.deviceGetOnUncapturedError(this, native);
      }
      return this._onuncapturederror;
    }

    set onuncapturederror(handler) {
      if (handler !== null && handler !== undefined && typeof handler !== 'function') {
        failValidation('GPUDevice.onuncapturederror', 'handler must be a function or null');
      }
      setUncapturedErrorAttribute(this, handler);
      if (!this._destroyed && typeof backend.deviceSetOnUncapturedError === 'function') {
        const native = assertLiveResource(this, 'GPUDevice.onuncapturederror', 'GPUDevice');
        backend.deviceSetOnUncapturedError(this, native, handler ?? null);
        return;
      }
    }

    createBuffer(descriptor) {
      const path = 'GPUDevice.createBuffer';
      // A mapping larger than maxBufferSize is host memory of the requested
      // size, allocated on the content timeline before validation: an
      // allocation the engine cannot make throws RangeError
      // (https://gpuweb.github.io/gpuweb/#dom-gpudevice-createbuffer).
      const requestedSize = descriptor?.size;
      const hostMapping = descriptor?.mappedAtCreation === true && Number.isSafeInteger(requestedSize)
        && requestedSize > (this.limits?.maxBufferSize ?? WEBGPU_DEFAULT_LIMITS.maxBufferSize)
        ? new ArrayBuffer(requestedSize)
        : null;
      return createReportingErrors(this, path, () => {
        const validated = assertBufferDescriptor(descriptor, path);
        if (validated.size > (this.limits?.maxBufferSize ?? WEBGPU_DEFAULT_LIMITS.maxBufferSize)) {
          failValidation(path, 'descriptor.size exceeds device.limits.maxBufferSize');
        }
        const native = backend.deviceCreateBuffer(this, validated);
        if (native === null) {
          return null;
        }
        const buffer = new DoeGPUBuffer(native, this._instance, validated.size, validated.usage, this.queue, this);
        buffer.label = descriptor?.label ?? '';
        if (validated.mappedAtCreation && typeof backend.bufferMarkMappedAtCreation === 'function') {
          backend.bufferMarkMappedAtCreation(buffer);
          buffer._mapState = 'mapped';
        }
        return buffer;
      }, () => this._createErrorScopeFallbackBuffer(
        labelOf(descriptor),
        descriptor?.size,
        Boolean(descriptor?.mappedAtCreation),
        hostMapping,
        descriptor?.usage,
      ));
    }

    // An invalid buffer reports the size and usage it was created with
    // (GPUBuffer reflection); its stand-in allocation has its own.
    _createErrorScopeFallbackBuffer(label = '', requestedSize = 4, mappedAtCreation = false, hostMapping = null,
      requestedUsage = undefined) {
      const fallbackSize = Number.isSafeInteger(requestedSize)
        && requestedSize >= 0
        && requestedSize <= (this.limits?.maxBufferSize ?? WEBGPU_DEFAULT_LIMITS.maxBufferSize)
        ? requestedSize
        : 4;
      const descriptor = {
        label,
        size: fallbackSize,
        usage: globals.GPUBufferUsage.COPY_SRC | globals.GPUBufferUsage.MAP_WRITE,
        mappedAtCreation: mappedAtCreation && hostMapping === null,
      };
      // A lost device gets no stand-in allocation.
      const native = isDeviceLost(this) ? null : backend.deviceCreateBuffer(this, descriptor);
      const reportedUsage = Number.isInteger(requestedUsage) && requestedUsage >= 0 && requestedUsage <= UINT32_MAX
        ? requestedUsage
        : descriptor.usage;
      const buffer = markInvalid(
        new DoeGPUBuffer(native, this._instance, descriptor.size, reportedUsage, this.queue, this),
        label,
      );
      buffer._creationValidationError = true;
      if (hostMapping !== null || (native === null && mappedAtCreation)) {
        const size = Number.isSafeInteger(requestedSize) && requestedSize >= 0 ? requestedSize : fallbackSize;
        buffer._lostDeviceMapping = hostMapping ?? new ArrayBuffer(size);
        // Device destruction must end a host mapping even before the first getMappedRange().
        buffer._mappedRef = trackHostObject(this._mappedBuffers ??= new Set(), buffer);
      } else if (native !== null && mappedAtCreation && typeof backend.bufferMarkMappedAtCreation === 'function') {
        backend.bufferMarkMappedAtCreation(buffer);
        buffer._mapState = 'mapped';
      }
      return buffer;
    }

    createShaderModule(descriptor) {
      const path = 'GPUDevice.createShaderModule';
      return createReportingErrors(this, path, () => {
        const objectDescriptor = assertObject(descriptor, path, 'descriptor');
        const code = objectDescriptor.code ?? objectDescriptor.source;
        assertString(code, path, 'descriptor.code');
        if (backend.preflightShaderSourceOnCreate !== false) {
          const preflight = backend.preflightShaderSource(code);
          if (!preflight.ok) {
            shaderCheckFailure(path, preflight);
          }
        }
        const hints = objectDescriptor.compilationHints ?? null;
        const native = backend.deviceCreateShaderModule(this, code, hints, objectDescriptor.label ?? null);
        if (native === null) {
          return null;
        }
        const module = new DoeGPUShaderModule(native, code, this);
        module.label = objectDescriptor.label ?? '';
        return module;
      }, () => markInvalid(
        new DoeGPUShaderModule(null, typeof descriptor?.code === 'string' ? descriptor.code : '', this),
        labelOf(descriptor),
      ));
    }

    // Validates a compute pipeline descriptor and returns how to create it;
    // wrap(native) returns the pipeline, or null for a provider rejection.
    _computePipelineRequest(descriptor, path) {
      const pipelineDescriptor = assertObject(descriptor, path, 'descriptor');
      const compute = assertObject(pipelineDescriptor.compute, path, 'descriptor.compute');
      const shader = compute.module;
      const shaderNative = assertLiveResource(shader, path, 'GPUShaderModule');
      const entryPoint = inferShaderEntryPoint(shader, compute.entryPoint, 'compute', path, 'descriptor.compute.entryPoint');
      assertShaderEntryPoint(shader, entryPoint, path);
      const layout = pipelineDescriptor.layout === 'auto' || pipelineDescriptor.layout === undefined
        ? null
        : pipelineDescriptor.layout;
      if (layout !== null) {
        assertLiveResource(layout, path, 'GPUPipelineLayout');
      }
      const autoLayoutEntriesByGroup = layout
        ? null
        : backend.requireAutoLayoutEntriesFromNative(shader, globals.GPUShaderStage.COMPUTE, path, entryPoint);
      const constants = normalizePipelineConstants(compute.constants, path, 'descriptor.compute.constants');
      const label = pipelineDescriptor.label || undefined;
      const layoutNative = layout?._native ?? null;
      return {
        create: () => backend.deviceCreateComputePipeline(this, shaderNative, entryPoint, layoutNative, constants, label),
        createAsync: typeof backend.deviceCreateComputePipelineAsync === 'function'
          ? () => backend.deviceCreateComputePipelineAsync(this, shaderNative, entryPoint, layoutNative, constants, label)
          : null,
        wrap: (native) => {
          if (native === null) {
            return null;
          }
          const pipeline = new DoeGPUComputePipeline(native, this, layout, autoLayoutEntriesByGroup);
          pipeline.label = pipelineDescriptor.label ?? '';
          return pipeline;
        },
      };
    }

    createComputePipeline(descriptor) {
      const path = 'GPUDevice.createComputePipeline';
      return createReportingErrors(this, path, () => {
        const request = this._computePipelineRequest(descriptor, path);
        return request.wrap(request.create());
      }, () => markInvalid(new DoeGPUComputePipeline(null, this, null, null), labelOf(descriptor)));
    }

    // Rejects with GPUPipelineError for every failure; no error reaches a scope.
    async createComputePipelineAsync(descriptor) {
      const path = 'GPUDevice.createComputePipelineAsync';
      if (isDeviceLost(this)) {
        return markInvalid(new DoeGPUComputePipeline(null, this, null, null), labelOf(descriptor));
      }
      try {
        const request = this._computePipelineRequest(descriptor, path);
        const creation = request.createAsync?.() ?? null;
        const native = creation === null
          ? createWithProviderMessage(this, path, request.create)
          : await creation;
        const pipeline = request.wrap(native);
        if (pipeline === null) {
          throw providerRejection(path);
        }
        return pipeline;
      } catch (error) {
        throw wrapPipelineError(error);
      }
    }

    createBindGroupLayout(descriptor) {
      const path = 'GPUDevice.createBindGroupLayout';
      return createReportingErrors(this, path, () => {
        const layoutDescriptor = assertObject(descriptor, path, 'descriptor');
        // Every layout goes through complete entry descriptors: layout
        // compatibility compares each entry's type, visibility and sizes.
        const entries = assertArray(layoutDescriptor.entries ?? [], path, 'descriptor.entries')
          .map((entry, index) => normalizeBindGroupLayoutEntry(entry, index, path, this.features));
        const native = backend.deviceCreateBindGroupLayout(this, entries, layoutDescriptor.label || undefined);
        if (native === null) {
          return null;
        }
        const bgl = new DoeGPUBindGroupLayout(native, this);
        bgl.label = layoutDescriptor.label ?? '';
        return bgl;
      }, () => markInvalid(new DoeGPUBindGroupLayout(null, this), labelOf(descriptor)));
    }

    createBindGroup(descriptor) {
      const path = 'GPUDevice.createBindGroup';
      return createReportingErrors(this, path, () => {
        const bindGroupDescriptor = assertObject(descriptor, path, 'descriptor');
        const layoutNative = assertLiveResource(bindGroupDescriptor.layout, path, 'GPUBindGroupLayout');
        // A view made after its texture's destroy(), a destroyed GPUTexture or
        // a destroyed GPUBuffer has no native handle; the bind group is still
        // valid (WebGPU validates destroyed resources at submit) and any
        // command buffer that uses it fails at submit.
        let destroyedKind = null;
        if (Array.isArray(bindGroupDescriptor.entries)) {
          for (const entry of bindGroupDescriptor.entries) destroyedKind ??= destroyedBindingKind(entry?.resource);
        }
        if (destroyedKind !== null) {
          const bg = new DoeGPUBindGroup(null, this);
          bg._textureDestroyed = true;
          bg._destroyedResourceKind = destroyedKind;
          bg.label = bindGroupDescriptor.label ?? '';
          return bg;
        }
        let native = tryCreateBufferBindGroupFast4(backend, this, layoutNative, bindGroupDescriptor);
        if (native === FAST_PATH_NOT_APPLIED) {
          const entries = assertArray(bindGroupDescriptor.entries ?? [], path, 'descriptor.entries')
            .map((entry, index) => {
              const binding = assertObject(entry, path, `descriptor.entries[${index}]`);
              const resource = assertBindGroupResource(binding.resource, path);
              const normalized = {
                binding: assertIntegerInRange(binding.binding, path, `descriptor.entries[${index}].binding`, { min: 0, max: UINT32_MAX }),
                buffer: resource.buffer,
                sampler: resource.sampler,
                textureView: resource.textureView,
                externalTexture: resource.externalTexture,
                offset: resource.offset ?? 0,
              };
              if (resource.size !== undefined) {
                normalized.size = resource.size;
              }
              return normalized;
            });
          native = backend.deviceCreateBindGroup(this, layoutNative, entries, bindGroupDescriptor.label || undefined);
        }
        if (native === null) {
          return null;
        }
        const bg = new DoeGPUBindGroup(native, this);
        bg.label = bindGroupDescriptor.label ?? '';
        return bg;
      }, () => markInvalid(new DoeGPUBindGroup(null, this), labelOf(descriptor)));
    }

    createPipelineLayout(descriptor) {
      const path = 'GPUDevice.createPipelineLayout';
      return createReportingErrors(this, path, () => {
        const layoutDescriptor = assertObject(descriptor, path, 'descriptor');
        const layouts = assertArray(layoutDescriptor.bindGroupLayouts ?? [], path, 'descriptor.bindGroupLayouts')
          // sequence<GPUBindGroupLayout?>: a null entry is an empty group.
          .map((layout, index) => (layout == null
            ? null
            : assertLiveResource(layout, path, `descriptor.bindGroupLayouts[${index}]`)));
        const immediateSize = assertIntegerInRange(
          layoutDescriptor.immediateSize ?? 0,
          path,
          'descriptor.immediateSize',
          { min: 0, max: UINT32_MAX },
        );
        const native = backend.deviceCreatePipelineLayout(this, layouts, layoutDescriptor.label || undefined, immediateSize);
        if (native === null) {
          return null;
        }
        const pl = new DoeGPUPipelineLayout(native, this);
        pl.label = layoutDescriptor.label ?? '';
        return pl;
      }, () => markInvalid(new DoeGPUPipelineLayout(null, this), labelOf(descriptor)));
    }

    // Descriptor failures are validation errors; an allocation failure the
    // provider reports as out-of-memory reaches the scopes from the provider.
    createTexture(descriptor) {
      const path = 'GPUDevice.createTexture';
      return createReportingErrors(this, path, () => {
        const textureDescriptor = assertObject(descriptor, path, 'descriptor');
        const size = assertTextureSize(textureDescriptor.size, path);
        const usage = assertIntegerInRange(textureDescriptor.usage, path, 'descriptor.usage', { min: 1 });
        const normalizedDescriptor = normalizeTextureDescriptor(textureDescriptor, size, usage, this.features, path);
        return this._createTextureFromNormalizedDescriptor(descriptor, normalizedDescriptor, size, usage);
      }, () => markInvalid(new DoeGPUTexture(null, this, invalidTextureMeta(descriptor)), labelOf(descriptor)));
    }

    _createTextureFromNormalizedDescriptor(textureDescriptor, normalizedDescriptor, size, usage) {
      const native = backend.deviceCreateTexture(this, normalizedDescriptor, size, usage);
      if (native === null) {
        return null;
      }
      const texture = new DoeGPUTexture(native, this, {
        width: size.width,
        height: size.height,
        depthOrArrayLayers: size.depthOrArrayLayers,
        mipLevelCount: normalizedDescriptor.mipLevelCount ?? 1,
        sampleCount: normalizedDescriptor.sampleCount ?? 1,
        dimension: normalizedDescriptor.dimension,
        format: normalizedDescriptor.format ?? 'rgba8unorm',
        usage,
        viewFormats: Array.isArray(textureDescriptor.viewFormats) ? textureDescriptor.viewFormats : [],
      });
      texture.label = normalizedDescriptor.label ?? '';
      texture._features = this.features;
      return texture;
    }

    createSampler(descriptor = {}) {
      const path = 'GPUDevice.createSampler';
      return createReportingErrors(this, path, () => {
        const normalizedDescriptor = normalizeSamplerDescriptor(descriptor, path);
        const native = backend.deviceCreateSampler(this, normalizedDescriptor);
        if (native === null) {
          return null;
        }
        const sampler = new DoeGPUSampler(native, this);
        sampler.label = normalizedDescriptor?.label ?? '';
        return sampler;
      }, () => markInvalid(new DoeGPUSampler(null, this), labelOf(descriptor)));
    }

    // Validates a render pipeline descriptor and returns how to create it;
    // wrap(native) returns the pipeline, or null for a provider rejection.
    _renderPipelineRequest(descriptor, path) {
      const renderDescriptor = assertObject(descriptor, path, 'descriptor');
      const vertex = assertObject(renderDescriptor.vertex, path, 'descriptor.vertex');
      const vertexModule = assertLiveResource(vertex.module, path, 'GPUShaderModule');
      const fragmentStage = normalizeFragmentStage(renderDescriptor, this.features, path);
      const vertexBuffers = vertex.buffers === undefined
        ? []
        : normalizeVertexBufferLayouts(vertex.buffers, path);
      const layout = renderDescriptor.layout === 'auto' || renderDescriptor.layout === undefined
        ? null
        : renderDescriptor.layout;
      if (layout !== null) {
        assertLiveResource(layout, path, 'GPUPipelineLayout');
      }
      const pipelineDescriptor = {
        layout: layout?._native ?? null,
        vertexModule,
        vertexEntryPoint: inferShaderEntryPoint(vertex.module, vertex.entryPoint, 'vertex', path, 'descriptor.vertex.entryPoint'),
        vertexBuffers,
        vertexConstants: normalizePipelineConstants(vertex.constants, path, 'descriptor.vertex.constants'),
        ...fragmentStage,
        primitive: normalizePrimitiveState(renderDescriptor.primitive ?? null, path),
        depthStencil: normalizeDepthStencilState(renderDescriptor.depthStencil ?? null, this.features, path),
        multisample: renderDescriptor.multisample ?? null,
      };
      // Read now: the device may be destroyed before an asynchronous pipeline arrives.
      const autoLayoutEntriesByGroup = layout
        ? null
        : renderAutoLayoutEntriesByGroup({
          layout: renderDescriptor.layout,
          vertexModule: vertex.module,
          fragmentModule: renderDescriptor.fragment?.module ?? null,
        }, path);
      const label = renderDescriptor.label ?? '';
      return {
        create: () => backend.deviceCreateRenderPipeline(this, pipelineDescriptor),
        createAsync: typeof backend.deviceCreateRenderPipelineAsync === 'function'
          ? () => backend.deviceCreateRenderPipelineAsync(this, pipelineDescriptor)
          : null,
        wrap: (native) => {
          if (native === null) {
            return null;
          }
          const rp = new DoeGPURenderPipeline(native, this, layout, autoLayoutEntriesByGroup);
          rp.label = label;
          return rp;
        },
      };
    }

    createRenderPipeline(descriptor) {
      const path = 'GPUDevice.createRenderPipeline';
      return createReportingErrors(this, path, () => {
        const request = this._renderPipelineRequest(descriptor, path);
        return request.wrap(request.create());
      }, () => markInvalid(new DoeGPURenderPipeline(null, this, null, null), labelOf(descriptor)));
    }

    // Rejects with GPUPipelineError for every failure; no error reaches a scope.
    async createRenderPipelineAsync(descriptor) {
      const path = 'GPUDevice.createRenderPipelineAsync';
      if (isDeviceLost(this)) {
        return markInvalid(new DoeGPURenderPipeline(null, this, null, null), labelOf(descriptor));
      }
      try {
        const request = this._renderPipelineRequest(descriptor, path);
        const creation = request.createAsync?.() ?? null;
        const native = creation === null
          ? createWithProviderMessage(this, path, request.create)
          : await creation;
        const pipeline = request.wrap(native);
        if (pipeline === null) {
          throw providerRejection(path);
        }
        return pipeline;
      } catch (error) {
        throw wrapPipelineError(error);
      }
    }

    createRenderBundleEncoder(descriptor) {
      const path = 'GPUDevice.createRenderBundleEncoder';
      if (!encoderClasses?.DoeGPURenderBundleEncoder) {
        failUnsupported(path, 'render bundle encoder surface unavailable on this package build');
      }
      return createReportingErrors(this, path, () => {
        const bundleDescriptor = assertObject(descriptor, path, 'descriptor');
        assertLiveResource(this, path, 'GPUDevice');
        const colorFormats = assertArray(bundleDescriptor.colorFormats ?? [], path, 'descriptor.colorFormats');
        // Feature-gated formats throw TypeError (content timeline).
        colorFormats.forEach((format, index) => {
          if (format != null) normalizeTextureFormat(format, path, `descriptor.colorFormats[${index}]`, this.features);
        });
        if (bundleDescriptor.depthStencilFormat != null) {
          normalizeTextureFormat(bundleDescriptor.depthStencilFormat, path, 'descriptor.depthStencilFormat', this.features);
        }
        if (!colorFormats.some((format) => format != null) && bundleDescriptor.depthStencilFormat == null) {
          failValidation(path, 'descriptor needs a non-null color format or a depthStencilFormat');
        }
        const rbe = backend.deviceCreateRenderBundleEncoder(this, bundleDescriptor, encoderClasses);
        if (rbe === null) {
          return null;
        }
        rbe.label = bundleDescriptor.label ?? '';
        return observeDeviceCommandEncoder(this, rbe, 'bundle', bundleDescriptor);
      }, () => {
        const rbe = markInvalid(new encoderClasses.DoeGPURenderBundleEncoder(null, this), labelOf(descriptor));
        rbe._invalidMessage = `${path}: the render bundle encoder is invalid because its creation failed validation`;
        return rbe;
      });
    }

    createQuerySet(descriptor) {
      const path = 'GPUDevice.createQuerySet';
      return createReportingErrors(this, path, () => {
        assertLiveResource(this, path, 'GPUDevice');
        const queryDescriptor = normalizeQuerySetDescriptor(descriptor, path);
        // A timestamp set without timestamp-query is a content-timeline TypeError.
        if (queryDescriptor.type === 'timestamp' && !this.features.has('timestamp-query')) {
          throw new TypeError(`${path}: descriptor.type "timestamp" requires the timestamp-query feature`);
        }
        // An empty query set is valid; only a count past 4096 is an error.
        assertIntegerInRange(queryDescriptor.count, path, 'descriptor.count', { min: 0, max: UINT32_MAX });
        if (queryDescriptor.count > MAX_QUERY_SET_COUNT) {
          failValidation(path, `descriptor.count ${queryDescriptor.count} exceeds ${MAX_QUERY_SET_COUNT}`);
        }
        const native = backend.deviceCreateQuerySet(this, queryDescriptor);
        if (native === null) {
          return null;
        }
        const qs = new DoeGPUQuerySet(native, queryDescriptor.type, queryDescriptor.count, this);
        qs.label = queryDescriptor.label ?? '';
        return qs;
      }, () => markInvalid(
        new DoeGPUQuerySet(null, descriptor?.type, Number.isInteger(descriptor?.count) ? descriptor.count : 0, this),
        labelOf(descriptor),
      ));
    }

    createCommandEncoder(descriptor) {
      if (descriptor !== undefined) {
        assertObject(descriptor, 'GPUDevice.createCommandEncoder', 'descriptor');
      }
      if (!isDeviceLost(this)) {
        assertLiveResource(this, 'GPUDevice.createCommandEncoder', 'GPUDevice');
      }
      const encoder = backend.deviceCreateCommandEncoder(this, descriptor, classes);
      encoder.label = descriptor?.label ?? '';
      return observeDeviceCommandEncoder(this, encoder, 'command', descriptor);
    }

    importExternalTexture(descriptor) {
      const native = assertLiveResource(this, 'GPUDevice.importExternalTexture', 'GPUDevice');
      const textureDescriptor = assertObject(descriptor, 'GPUDevice.importExternalTexture', 'descriptor');
      if (typeof backend.deviceImportExternalTexture !== 'function') {
        failValidation(
          'GPUDevice.importExternalTexture',
          'importExternalTexture is not supported on this package surface',
        );
      }
      if (textureDescriptor.source == null) {
        failValidation('GPUDevice.importExternalTexture', 'descriptor.source is required');
      }
      if (textureDescriptor.colorSpace !== undefined) {
        assertNonEmptyString(
          textureDescriptor.colorSpace,
          'GPUDevice.importExternalTexture',
          'descriptor.colorSpace',
        );
      }
      if (textureDescriptor.label !== undefined && typeof textureDescriptor.label !== 'string') {
        failValidation('GPUDevice.importExternalTexture', 'descriptor.label must be a string');
      }
      return backend.deviceImportExternalTexture(this, native, textureDescriptor, classes);
    }

    destroy() {
      // Errors generated before destroy() are still delivered.
      this._drainProviderErrors();
      resolveDeviceLost(this, 'destroyed', 'GPUDevice.destroy() was called');
      // Destroying the device destroys, and so unmaps, every buffer.
      for (const ref of this._mappedBuffers ?? []) {
        const buffer = ref.deref();
        if (buffer === undefined) continue;
        buffer._endMapping();
        buffer._mapState = 'unmapped';
      }
      this._mappedBuffers?.clear();
      // The wrappers of any remaining host ranges were collected before device destruction.
      const refs = hostRanges.get(this);
      if (refs) {
        for (const ref of refs) detachHostRange(refs, ref);
        hostRanges.delete(this);
      }
      releaseRemaining(this);
      destroyResource(this, (native) => backend.deviceDestroy(native, this));
    }
  }

  // WebGPU has no adapter destroy: a native adapter is released when its JS
  // adapter is collected (devices hold their own native references).
  const adapterReleases = typeof FinalizationRegistry === 'function'
    ? new FinalizationRegistry((native) => {
      try { backend.adapterDestroy(native); } catch { /* the addon or library is gone */ }
    })
    : null;

  class DoeGPUAdapter {
    constructor(native, instance, requestOptions = null) {
      if (native != null) adapterReleases?.register(this, native, this);
      this._native = native;
      this._instance = instance;
      this._requestOptions = requestOptions;
      this._features = null;
      this._limits = null;
      this._info = null;
      this._consumed = false;
      this.label = '';
      initResource(this, 'GPUAdapter');
    }

    get features() {
      if (this._features === null) {
        this._features = backend.adapterFeatures(assertLiveResource(this, 'GPUAdapter.features', 'GPUAdapter'));
      }
      return this._features;
    }

    get limits() {
      if (this._limits === null) {
        this._limits = backend.adapterLimits(assertLiveResource(this, 'GPUAdapter.limits', 'GPUAdapter'));
      }
      return this._limits;
    }

    get info() {
      if (this._info !== null) {
        return this._info;
      }
      this._info = adapterInfoObject(typeof backend.adapterGetInfo === 'function'
        ? backend.adapterGetInfo(this, this._native)
        : EMPTY_ADAPTER_INFO);
      return this._info;
    }

    async requestDevice(descriptor) {
      if (this._consumed) {
        throw operationError('GPUAdapter.requestDevice: adapter has already produced a device');
      }
      assertLiveResource(this, 'GPUAdapter.requestDevice', 'GPUAdapter');
      const normalized = normalizeRequestDeviceDescriptor(descriptor, 'GPUAdapter.requestDevice');
      validateRequiredFeatures(this, normalized);
      const resolvedLimits = resolveDeviceLimits(this, normalized);
      const deviceResult = backend.adapterRequestDevice(this, nativeRequestDeviceDescriptor(normalized), classes);
      this._consumed = true;
      let device;
      let requestFailed = false;
      try {
        device = await deviceResult;
      } catch (error) {
        requestFailed = true;
        throw error;
      } finally {
        // A consumed adapter only answers features, limits and info: cache them
        // and release the native adapter now (its device holds its own native
        // references), so adapters do not outlive their use until collection.
        try {
          void this.features;
          void this.limits;
          void this.info;
        } catch {
          // Best-effort metadata caching before destroying the adapter.
        }
        const native = this._native;
        this._native = null;
        adapterReleases?.unregister(this);
        try {
          if (native != null) backend.adapterDestroy(native);
        } catch (destroyError) {
          if (!requestFailed) throw destroyError;
        }
      }
      void device.features; // Cached for use after destroy(). The backend also lists the features that others imply.
      device._limits = resolvedLimits;
      return device;
    }

    destroy() {
      adapterReleases?.unregister(this);
      destroyResource(this, (native) => backend.adapterDestroy(native));
    }
  }

  class DoeGPU {
    constructor(instance) {
      this._instance = instance;
    }

    get wgslLanguageFeatures() {
      this._wgslLanguageFeatures ??= backend.wgslLanguageFeatures(this._instance);
      return this._wgslLanguageFeatures;
    }

    getPreferredCanvasFormat() {
      return 'bgra8unorm';
    }

    async requestAdapter(options) {
      const normalized = normalizeRequestAdapterOptions(options, 'GPU.requestAdapter');
      if (
        normalized?.featureLevel !== undefined
        && normalized.featureLevel !== 'core'
        && normalized.featureLevel !== 'compatibility'
      ) {
        return null;
      }
      const adapter = await backend.gpuRequestAdapter(
        this,
        normalized,
        classes,
      );
      // A forceFallbackAdapter request resolves to a fallback adapter or null,
      // never to an ordinary one a provider returned instead.
      if (adapter && normalized?.forceFallbackAdapter === true && adapter.info?.isFallbackAdapter !== true) {
        adapter.destroy?.();
        return null;
      }
      return adapter;
    }
  }

  classes = {
    DoeGPUBuffer,
    DoeGPUQueue,
    DoeGPUTexture,
    DoeGPUTextureView,
    DoeGPUSampler,
    DoeGPURenderPipeline,
    DoeGPUShaderModule,
    DoeGPUComputePipeline,
    DoeGPUBindGroupLayout,
    DoeGPUBindGroup,
    DoeGPUPipelineLayout,
    DoeGPUQuerySet,
    DoeGPUDevice,
    DoeGPUAdapter,
    DoeGPUAdapterInfo,
    DoeGPUCompilationInfo,
    DoeGPUCompilationMessage,
    DoeGPU,
  };
  // The info interfaces carry frozen provider fields and no internals.
  const infoInterfaces = new Set([DoeGPUAdapterInfo, DoeGPUCompilationInfo, DoeGPUCompilationMessage]);
  for (const Wrapper of Object.values(classes)) {
    if (!infoInterfaces.has(Wrapper)) hideInternalFields(Wrapper.prototype);
  }
  return classes;
}

export {
  createFullSurfaceClasses,
  createGpuError,
  isDeviceLost,
  deliverDeviceError,
  collectDeviceErrors,
  addDeviceEventListener,
  setUncapturedErrorAttribute,
  removeDeviceEventListener,
  dispatchDeviceEvent,
  operationError,
  createDeviceLostState,
  resolveDeviceLost,
  GPUError,
  GPUValidationError,
  GPUOutOfMemoryError,
  GPUInternalError,
  GPUPipelineError,
  GPUDeviceLostInfo,
  GPUUncapturedErrorEvent,
};
