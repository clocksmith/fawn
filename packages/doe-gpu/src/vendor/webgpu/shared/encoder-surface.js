import {
  UINT32_MAX,
  failValidation,
  describeResourceLabel,
  initResource,
  hideInternalFields,
  markInvalid,
  isInvalidResource,
  assertObject,
  assertArray,
  assertIntegerInRange,
  assertLiveResource,
  destroyResource,
  releaseWhenCollected,
  normalizeOrigin3D,
  normalizeExtent3D,
} from './resource-lifecycle.js';
import { normalizeGpuColor } from './validation.js';
import {
  isDeviceLost,
  deliverDeviceError,
  collectDeviceErrors,
  GPUValidationError,
} from './full-surface.js';

const UINT32_RANGE = Object.freeze({ min: 0, max: UINT32_MAX });
const NON_NEGATIVE_RANGE = Object.freeze({ min: 0 });
const POSITIVE_RANGE = Object.freeze({ min: 1 });
const POSITIVE_UINT32_RANGE = Object.freeze({ min: 1, max: UINT32_MAX });

// https://gpuweb.github.io/gpuweb/#dom-gpubindingcommandsmixin-setimmediates
// (content timeline): dataOffset and size count elements of a typed array
// (bytes for an ArrayBuffer); a range past the data or a byte size that is not a
// multiple of 4 throws OperationError. rangeOffset limits are device validation.
function immediateOperationError(path, message) {
  const text = `${path}: ${message}`;
  if (typeof DOMException === 'function') return new DOMException(text, 'OperationError');
  const error = new Error(text);
  error.name = 'OperationError';
  return error;
}

function normalizeImmediateDataInput(data, dataOffset = 0, size, path) {
  const isSharedArrayBuffer = typeof SharedArrayBuffer !== 'undefined' && data instanceof SharedArrayBuffer;
  if (!ArrayBuffer.isView(data) && !(data instanceof ArrayBuffer) && !isSharedArrayBuffer) {
    failValidation(path, 'data must be an ArrayBuffer, SharedArrayBuffer, TypedArray, or DataView');
  }
  assertIntegerInRange(dataOffset, path, 'dataOffset', { min: 0 });
  if (size !== undefined) {
    assertIntegerInRange(size, path, 'size', { min: 0 });
  }
  const elementSize = ArrayBuffer.isView(data) && !(data instanceof DataView) ? data.BYTES_PER_ELEMENT : 1;
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  const elements = bytes.byteLength / elementSize;
  const count = size === undefined ? Math.max(0, elements - dataOffset) : size;
  if (dataOffset + count > elements) {
    throw immediateOperationError(path, `data range ${dataOffset}+${count} exceeds ${elements} elements`);
  }
  if ((count * elementSize) % 4 !== 0) {
    throw immediateOperationError(path, `content size ${count * elementSize} bytes is not a multiple of 4`);
  }
  return bytes.subarray(dataOffset * elementSize, (dataOffset + count) * elementSize);
}

// WebIDL [EnforceRange] integer conversion: ToNumber, reject NaN and
// infinities, truncate, then range-check (TypeError on failure).
function enforceRange(value, path, label, max) {
  if (typeof value === 'bigint' || typeof value === 'symbol') {
    throw new TypeError(`${path}: ${label} must be a number`);
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new TypeError(`${path}: ${label} must be a finite number`);
  }
  const integer = Math.trunc(number);
  if (integer < 0 || integer > max) {
    throw new TypeError(`${path}: ${label} ${integer} is outside [0, ${max}]`);
  }
  return integer;
}

// setBindGroup(index, bindGroup, dynamicOffsets = []) and
// setBindGroup(index, bindGroup, dynamicOffsetsData, dataStart, dataLength).
// Returns the offsets as a Uint32Array copy, or null when there are none.
function normalizeDynamicOffsets(path, argumentCount, offsets, dataStart, dataLength) {
  if (argumentCount > 3) {
    if (!(offsets instanceof Uint32Array)) {
      throw new TypeError(`${path}: dynamicOffsetsData must be a Uint32Array`);
    }
    const start = enforceRange(dataStart, path, 'dynamicOffsetsDataStart', Number.MAX_SAFE_INTEGER);
    const length = enforceRange(dataLength, path, 'dynamicOffsetsDataLength', UINT32_MAX);
    if (start + length > offsets.length) {
      throw new RangeError(`${path}: dynamicOffsetsDataStart + dynamicOffsetsDataLength exceeds dynamicOffsetsData.length`);
    }
    return length === 0 ? null : offsets.slice(start, start + length);
  }
  if (offsets === undefined) {
    return null;
  }
  if (offsets === null || typeof offsets[Symbol.iterator] !== 'function') {
    throw new TypeError(`${path}: dynamicOffsets must be a sequence of GPUBufferDynamicOffset`);
  }
  const values = Array.from(offsets, (value) => enforceRange(value, path, 'dynamic offset', UINT32_MAX));
  return values.length === 0 ? null : Uint32Array.from(values);
}

// GPUBindGroup? : null and undefined both unbind the slot.
function normalizeBindGroup(bindGroup, path) {
  return bindGroup == null ? null : assertLiveResource(bindGroup, path, 'GPUBindGroup');
}

// === Invalid objects in encoders ===
// A command that names an invalid object makes its encoder invalid (WebGPU
// "invalidate the encoder"): it records nothing, later binding, draw and
// dispatch commands record nothing, and finish() reports the error.
// finish() generates one validation error at most and never throws: the
// first validation error reported while it ran (package or provider), else
// the invalid-object use that invalidated the encoder. An out-of-memory or
// internal error is a different error and still reaches its own scope (first
// of each).
function reportFinishError(device, errors, invalidMessage) {
  if (errors.length === 0 && invalidMessage == null) return;
  const reported = new Set();
  for (const { filter, error } of errors) {
    if (reported.has(filter)) continue;
    reported.add(filter);
    deliverDeviceError(device, filter, error);
  }
  if (invalidMessage != null && !reported.has('validation')) {
    deliverDeviceError(device, 'validation', new GPUValidationError(invalidMessage));
  }
}

function invalidUseMessage(path, first, second) {
  const invalid = isInvalidResource(first) ? first : (isInvalidResource(second) ? second : null);
  return invalid === null
    ? null
    : `${path}: ${describeResourceLabel(invalid)} is invalid because its creation failed validation`;
}

function invalidateEncoder(encoder, message) {
  if (encoder._invalidMessage == null) {
    encoder._invalidMessage = message;
  }
}

// WebGPU "validate the encoder state" for an ended encoder: the command
// generates a validation error now and records nothing.
function encoderEnded(device, message) {
  deliverDeviceError(device, 'validation', new GPUValidationError(message));
  return true;
}

const DESTROYED_RESOURCE_KINDS = { GPUTexture: 'texture', GPUBuffer: 'buffer', GPUQuerySet: 'query set' };

// A texture, buffer or query set destroyed before this command, or a view
// created after its texture was destroyed, has no native handle. WebGPU still
// encodes the command and rejects the submission
// (https://gpuweb.github.io/gpuweb/#dom-gpuqueue-submit), so the encoder
// records nothing for it and its command buffer fails at submit
// (queue.submit reports the error).
function isDestroyedResourceUse(resource) {
  return resource != null && (resource._textureDestroyed === true
    || (DESTROYED_RESOURCE_KINDS[resource._resourceLabel] !== undefined && resource._destroyed && !resource._invalid));
}

function destroyedResourceUse(encoder, path, resources) {
  return reportDestroyedResourceUse(encoder, path, resources.find(isDestroyedResourceUse));
}

function reportDestroyedResourceUse(encoder, path, destroyed) {
  if (destroyed === undefined) {
    return false;
  }
  const kind = destroyed._destroyedResourceKind ?? DESTROYED_RESOURCE_KINDS[destroyed._resourceLabel] ?? 'texture';
  encoder._submitError ??= `${path}: ${describeResourceLabel(destroyed)} names a destroyed ${kind}`;
  return true;
}

// True when a command that names `first`/`second` must record nothing: the
// device is lost (every command is inert), an object is invalid, or a texture
// is destroyed.
// Lazily batched commands name only natives (compute pipelines, bind groups,
// buffers). The encoder, then its command buffer, keeps their objects
// reachable so a collected object's release cannot run before the commands
// reach the provider, which retains what it records.
function retainCommandObjects(encoder, first, second = null) {
  const retained = encoder._commandObjects ??= new Set();
  if (first != null) retained.add(first);
  if (second != null) retained.add(second);
}

// A copy that waits in the encoder names natives that destroy() releases: once
// one of its buffers is destroyed the copy must not reach the provider, and
// the command buffer fails at submit. The other commands stay, so that finish()
// still reports an invalid one.
function dropDestroyedCopies(encoder) {
  const destroyedBuffer = ({ from, to }) => [from, to].find(isDestroyedResourceUse);
  const destroyed = encoder._commands?.find(destroyedBuffer);
  if (destroyed === undefined) return;
  reportDestroyedResourceUse(encoder, 'GPUCommandEncoder.copyBufferToBuffer', destroyedBuffer(destroyed));
  encoder._commands = encoder._commands.filter((command) => !destroyedBuffer(command));
}

// The GPUDevice that created an object, following resource owners (a view's
// texture, a texture's device), or null when the chain names none.
function objectDevice(object) {
  let current = object;
  for (let depth = 0; current != null && typeof current === 'object' && depth < 4; depth += 1) {
    if (current._resourceLabel === 'GPUDevice') return current;
    current = current._resourceOwner;
  }
  return null;
}

// An object of another device makes the command invalid ("valid to use
// with"); lazily recorded commands may never reach the provider's own check.
function deviceMismatchMessage(encoder, path, first, second) {
  const object = isForeignObject(encoder, first) ? first : (isForeignObject(encoder, second) ? second : null);
  return object === null ? null : `${path}: ${describeResourceLabel(object)} belongs to a different device`;
}

function isForeignObject(encoder, object) {
  const device = objectDevice(object);
  return device !== null && encoder._device != null && device !== encoder._device;
}

function encoderSkipsUse(encoder, path, first = null, second = null) {
  if (isDeviceLost(encoder._device)) {
    return true;
  }
  const message = invalidUseMessage(path, first, second) ?? deviceMismatchMessage(encoder, path, first, second);
  if (message !== null) {
    invalidateEncoder(encoder, message);
    return true;
  }
  const destroyed = isDestroyedResourceUse(first) ? first : (isDestroyedResourceUse(second) ? second : undefined);
  return reportDestroyedResourceUse(encoder, path, destroyed);
}

// True when a binding, draw or dispatch command must record nothing: its pass
// has no native pass, its encoder is already invalid or fails at submit, or it
// names an invalid object or a destroyed texture.
function passSkipsCommand(pass, encoder, path, first = null, second = null) {
  if (pass === encoder && encoder._finished === true && !isDeviceLost(encoder._device)) {
    // A render bundle encoder after finish(): a validation error, and nothing
    // reaches its finished native encoder.
    deliverDeviceError(encoder._device, 'validation', new GPUValidationError(`${path}: the render bundle encoder is already finished`));
    return true;
  }
  return pass._invalid || encoder._invalidMessage != null || encoder._submitError != null
    || encoderSkipsUse(encoder, path, first, second);
}

// setBindGroup with index >= maxBindGroups invalidates the encoder
// (https://gpuweb.github.io/gpuweb/#dom-gpubindingcommandsmixin-setbindgroup).
// Checked here because a bind group naming a destroyed resource records
// nothing, so the provider never sees the index.
function bindGroupIndexInvalid(pass, encoder, path, index) {
  if (pass._invalid || (pass === encoder && encoder._finished === true) || isDeviceLost(encoder._device)) return false;
  const max = encoder._device?.limits?.maxBindGroups;
  if (!Number.isInteger(max) || index < max) return false;
  invalidateEncoder(encoder, `${path}: index ${index} must be less than device.limits.maxBindGroups (${max})`);
  return true;
}

const INDIRECT_USAGE = 0x0100;

// An indirect command's buffer range and usage, checked here for the same
// reason as the bind group index: a destroyed buffer records nothing
// (https://gpuweb.github.io/gpuweb/#dom-gpucomputepassencoder-dispatchworkgroupsindirect).
function indirectUseInvalid(pass, encoder, path, buffer, offset, bytes) {
  if (pass._invalid || (pass === encoder && encoder._finished === true) || isDeviceLost(encoder._device)) return false;
  if (buffer?._resourceLabel !== 'GPUBuffer' || buffer._invalid || !Number.isInteger(buffer.size)) return false;
  const message = (buffer.usage & INDIRECT_USAGE) === 0 ? 'indirectBuffer usage does not include INDIRECT'
    : offset % 4 !== 0 ? `indirectOffset ${offset} must be a multiple of 4`
      : offset + bytes > buffer.size ? `indirect range ${offset}+${bytes} exceeds buffer size ${buffer.size}`
        : null;
  if (message === null) return false;
  invalidateEncoder(encoder, `${path}: ${message}`);
  return true;
}

// A pass or bundle encoder that records nothing: it has no native pass, or
// its device is lost.
function passInert(pass) {
  return pass._invalid || isDeviceLost(pass._device ?? pass._encoder?._device);
}

// Objects a render pass descriptor names, for the invalid-object check.
function renderPassDescriptorObjects(descriptor) {
  const objects = [];
  if (Array.isArray(descriptor.colorAttachments)) {
    for (const attachment of descriptor.colorAttachments) {
      objects.push(attachment?.view, attachment?.resolveTarget);
    }
  }
  objects.push(
    descriptor.depthStencilAttachment?.view,
    descriptor.occlusionQuerySet,
    descriptor.timestampWrites?.querySet,
  );
  return objects;
}

// GPURenderPassDescriptor valid usage a provider cannot see through webgpu.h
// (https://gpuweb.github.io/gpuweb/#render-pass-descriptor-valid-usage): an
// invalid descriptor invalidates the encoder, so finish() reports the error.
function renderPassDescriptorMessage(encoder, descriptor) {
  const colors = descriptor.colorAttachments;
  if (!Array.isArray(colors)) return null;
  if (!colors.some((attachment) => attachment != null) && descriptor.depthStencilAttachment == null) {
    return 'descriptor needs a color attachment or a depthStencilAttachment';
  }
  const maxColorAttachments = encoder._device?.limits?.maxColorAttachments ?? 8;
  if (colors.length > maxColorAttachments) {
    return `descriptor.colorAttachments has ${colors.length} slots, more than maxColorAttachments (${maxColorAttachments})`;
  }
  for (const [index, attachment] of colors.entries()) {
    if (attachment == null || attachment.view == null) continue;
    // webgpu.h has no way to tell an absent depthSlice from a given one, so
    // definedness is checked here: a 3d view needs one, any other view none.
    const dimension = attachment.view._dimension ?? attachment.view.dimension;
    if (dimension === '3d' && attachment.depthSlice === undefined) {
      return `descriptor.colorAttachments[${index}].depthSlice is required for a 3d view`;
    }
    if (dimension !== undefined && dimension !== '3d' && attachment.depthSlice !== undefined) {
      return `descriptor.colorAttachments[${index}].depthSlice is only allowed for a 3d view`;
    }
  }
  const depth = descriptor.depthStencilAttachment;
  if (depth != null && depth.depthLoadOp === 'clear' && depth.depthClearValue === undefined) {
    return 'descriptor.depthStencilAttachment.depthClearValue is required when depthLoadOp is "clear"';
  }
  const writes = descriptor.timestampWrites;
  if (writes != null && writes.beginningOfPassWriteIndex === undefined && writes.endOfPassWriteIndex === undefined) {
    return 'descriptor.timestampWrites needs beginningOfPassWriteIndex or endOfPassWriteIndex';
  }
  return null;
}

function renderPassDescriptorInvalid(encoder, descriptor) {
  const message = renderPassDescriptorMessage(encoder, descriptor);
  if (message === null) return false;
  invalidateEncoder(encoder, `GPUCommandEncoder.beginRenderPass: ${message}`);
  return true;
}

function normalizeCopySize(copySize, path) {
  return normalizeExtent3D(copySize, path, 'copySize');
}

// Omitted strides stay undefined (WGPU_COPY_STRIDE_UNDEFINED at the addon); an
// explicit 0 is a real stride the spec validates against the copy height.
function assertOptionalStride(value, path, label) {
  if (value !== undefined) assertIntegerInRange(value, path, label, UINT32_RANGE);
  return value;
}

// A compute pass command on the common path: the pass is open and valid, its
// encoder valid and its device live, and each object it names a live, valid
// object of that device. _assertOpen, passSkipsCommand and assertLiveResource
// then report nothing, so the command records directly; any other state takes
// the full checks, which report the error.
function isPlainComputePass(pass) {
  const encoder = pass._encoder;
  const device = encoder._device;
  return pass._ended === false && pass._invalid === false && !encoder._finished
    && encoder._invalidMessage == null && encoder._submitError == null
    && device != null && device._destroyed !== true && (device._lostInfo ?? null) === null;
}

function isPlainDeviceObject(device, object) {
  return object != null && object._resourceOwner === device && object._native != null
    && object._destroyed === false && object._invalid === false && object._textureDestroyed !== true;
}

function createEncoderClasses(backend) {
  let classes = null;

  const _hasComputePassAssertOpen = typeof backend.computePassAssertOpen === 'function';
  const _hasCommandEncoderAssertOpen = typeof backend.commandEncoderAssertOpen === 'function';
  const commandBufferFinalizer = typeof FinalizationRegistry === 'function' && typeof backend.commandBufferDestroy === 'function'
    ? new FinalizationRegistry((native) => {
      backend.commandBufferDestroy(native);
    })
    : null;

  function releaseCommandBuffer(commandBuffer) {
    if (commandBuffer._destroyed) {
      return;
    }
    if (commandBuffer._finalizerToken && commandBufferFinalizer) {
      commandBufferFinalizer.unregister(commandBuffer._finalizerToken);
      commandBuffer._finalizerToken = null;
    }
    commandBuffer._commands = [];
    const native = commandBuffer._native;
    commandBuffer._native = null;
    commandBuffer._destroyed = true;
    if (native != null && typeof backend.commandBufferDestroy === 'function') {
      backend.commandBufferDestroy(native);
    }
  }

  function setPipelineChecked(pass, pipeline) {
    if (pass._assertOpen('GPUComputePassEncoder.setPipeline')) return;
    if (passSkipsCommand(pass, pass._encoder, 'GPUComputePassEncoder.setPipeline', pipeline)) return;
    retainCommandObjects(pass._encoder, pipeline);
    backend.computePassSetPipeline(
      pass,
      assertLiveResource(pipeline, 'GPUComputePassEncoder.setPipeline', 'GPUComputePipeline'),
    );
  }

  function setBindGroupChecked(pass, argumentCount, index, bindGroup, dynamicOffsets, dataStart, dataLength) {
    const path = 'GPUComputePassEncoder.setBindGroup';
    if (pass._assertOpen(path)) return;
    assertIntegerInRange(index, path, 'index', UINT32_RANGE);
    const offsets = normalizeDynamicOffsets(
      path,
      argumentCount,
      dynamicOffsets,
      dataStart,
      dataLength,
    );
    if (bindGroupIndexInvalid(pass, pass._encoder, path, index)) return;
    if (passSkipsCommand(pass, pass._encoder, path, bindGroup)) return;
    retainCommandObjects(pass._encoder, bindGroup);
    backend.computePassSetBindGroup(pass, index, normalizeBindGroup(bindGroup, path), offsets);
  }

  function dispatchWorkgroupsChecked(pass, x, y, z) {
    if (pass._assertOpen('GPUComputePassEncoder.dispatchWorkgroups')) return;
    assertIntegerInRange(x, 'GPUComputePassEncoder.dispatchWorkgroups', 'x', UINT32_RANGE);
    assertIntegerInRange(y, 'GPUComputePassEncoder.dispatchWorkgroups', 'y', UINT32_RANGE);
    assertIntegerInRange(z, 'GPUComputePassEncoder.dispatchWorkgroups', 'z', UINT32_RANGE);
    if (passSkipsCommand(pass, pass._encoder, 'GPUComputePassEncoder.dispatchWorkgroups')) return;
    backend.computePassDispatchWorkgroups(pass, x, y, z);
  }

  function copyBufferToBufferChecked(
    encoder, src, srcOffsetOrDst, dstOrSize, dstOffsetOrUndefined, sizeOrUndefined) {
    if (encoder._assertOpen('GPUCommandEncoder.copyBufferToBuffer')) return;
    const srcBuffer = src;
    const useNewSignature = typeof srcOffsetOrDst === 'object' && srcOffsetOrDst !== null;
    const srcOffset = useNewSignature ? 0 : srcOffsetOrDst;
    const dst = useNewSignature ? srcOffsetOrDst : dstOrSize;
    const dstOffset = useNewSignature ? 0 : dstOffsetOrUndefined;
    const explicitSize = useNewSignature ? dstOrSize : sizeOrUndefined;
    assertIntegerInRange(srcOffset, 'GPUCommandEncoder.copyBufferToBuffer', 'srcOffset', NON_NEGATIVE_RANGE);
    assertIntegerInRange(dstOffset, 'GPUCommandEncoder.copyBufferToBuffer', 'dstOffset', NON_NEGATIVE_RANGE);
    if (encoderSkipsUse(encoder, 'GPUCommandEncoder.copyBufferToBuffer', srcBuffer, dst)) return;
    const srcNative = assertLiveResource(srcBuffer, 'GPUCommandEncoder.copyBufferToBuffer', 'GPUBuffer');
    const dstNative = assertLiveResource(dst, 'GPUCommandEncoder.copyBufferToBuffer', 'GPUBuffer');
    const size = explicitSize === undefined ? Math.max(0, srcBuffer.size - srcOffset) : explicitSize;
    assertIntegerInRange(size, 'GPUCommandEncoder.copyBufferToBuffer', 'size', NON_NEGATIVE_RANGE);
    retainCommandObjects(encoder, srcBuffer, dst);
    backend.commandEncoderCopyBufferToBuffer(
      encoder,
      srcNative,
      srcOffset,
      dstNative,
      dstOffset,
      size,
      srcBuffer,
      dst,
    );
  }

  class DoeGPUComputePassEncoder {
    // Made for every submission: see WRAPPER_INTERNAL_FIELDS for why these are private.
    #encoder;
    #resourceOwner;
    #native;
    #lazy;
    #ended;
    #pipeline;
    #bindGroups;
    #immediates;
    #descriptor;
    #groupsSinceDispatch;
    get _encoder() { return this.#encoder; }
    set _encoder(value) { this.#encoder = value; }
    get _resourceOwner() { return this.#resourceOwner; }
    set _resourceOwner(value) { this.#resourceOwner = value; }
    get _native() { return this.#native; }
    set _native(value) { this.#native = value; }
    get _lazy() { return this.#lazy; }
    set _lazy(value) { this.#lazy = value; }
    get _ended() { return this.#ended; }
    set _ended(value) { this.#ended = value; }
    get _pipeline() { return this.#pipeline; }
    set _pipeline(value) { this.#pipeline = value; }
    get _bindGroups() { return this.#bindGroups; }
    set _bindGroups(value) { this.#bindGroups = value; }
    get _immediates() { return this.#immediates; }
    set _immediates(value) { this.#immediates = value; }
    get _descriptor() { return this.#descriptor; }
    set _descriptor(value) { this.#descriptor = value; }
    get _groupsSinceDispatch() { return this.#groupsSinceDispatch; }
    set _groupsSinceDispatch(value) { this.#groupsSinceDispatch = value; }

    constructor(state, encoder) {
      this._encoder = encoder;
      this.label = '';
      initResource(this, 'GPUComputePassEncoder', encoder);
      backend.computePassInit(this, state);
    }

    // True when the command must record nothing: the pass or its encoder has
    // ended, which is a validation error (WebGPU "validate the encoder state").
    _assertOpen(path) {
      // On a lost device every call is inert, so state errors are not reported.
      if (isDeviceLost(this._encoder?._device)) return false;
      if (this._ended) return encoderEnded(this._encoder._device, `${path}: compute pass is already ended`);
      if (this._encoder._finished) return encoderEnded(this._encoder._device, `${path}: command encoder is already finished`);
      if (_hasComputePassAssertOpen) {
        backend.computePassAssertOpen(this, path);
      }
      return false;
    }

    setPipeline(pipeline) {
      if (!_hasComputePassAssertOpen && isPlainComputePass(this)
        && isPlainDeviceObject(this._encoder._device, pipeline)) {
        retainCommandObjects(this._encoder, pipeline);
        backend.computePassSetPipeline(this, pipeline._native);
        return;
      }
      setPipelineChecked(this, pipeline);
    }

    setBindGroup(index, bindGroup, dynamicOffsets, dynamicOffsetsDataStart, dynamicOffsetsDataLength) {
      // An index below 4 is below every device's maxBindGroups (spec minimum 4).
      if (!_hasComputePassAssertOpen && arguments.length <= 3 && dynamicOffsets === undefined
        && (index >>> 0) === index && index < 4 && isPlainComputePass(this)
        && isPlainDeviceObject(this._encoder._device, bindGroup)) {
        retainCommandObjects(this._encoder, bindGroup);
        backend.computePassSetBindGroup(this, index, bindGroup._native, null);
        return;
      }
      setBindGroupChecked(
        this, arguments.length, index, bindGroup, dynamicOffsets, dynamicOffsetsDataStart, dynamicOffsetsDataLength);
    }

    setImmediates(index, data, dataOffset = 0, size) {
      if (this._assertOpen('GPUComputePassEncoder.setImmediates')) return;
      assertIntegerInRange(index, 'GPUComputePassEncoder.setImmediates', 'index', UINT32_RANGE);
      if (passSkipsCommand(this, this._encoder, 'GPUComputePassEncoder.setImmediates')) return;
      backend.computePassSetImmediates(
        this,
        index,
        normalizeImmediateDataInput(data, dataOffset, size, 'GPUComputePassEncoder.setImmediates'),
      );
    }

    dispatchWorkgroups(x, y = 1, z = 1) {
      if (!_hasComputePassAssertOpen && (x >>> 0) === x && (y >>> 0) === y && (z >>> 0) === z
        && isPlainComputePass(this)) {
        backend.computePassDispatchWorkgroups(this, x, y, z);
        return;
      }
      dispatchWorkgroupsChecked(this, x, y, z);
    }

    _dispatchBound(pipeline, bindGroup, x, y = 1, z = 1) {
      if (this._assertOpen('GPUComputePassEncoder._dispatchBound')) return;
      assertIntegerInRange(x, 'GPUComputePassEncoder._dispatchBound', 'x', UINT32_RANGE);
      assertIntegerInRange(y, 'GPUComputePassEncoder._dispatchBound', 'y', UINT32_RANGE);
      assertIntegerInRange(z, 'GPUComputePassEncoder._dispatchBound', 'z', UINT32_RANGE);
      if (passSkipsCommand(this, this._encoder, 'GPUComputePassEncoder._dispatchBound', pipeline, bindGroup)) return;
      retainCommandObjects(this._encoder, pipeline, bindGroup);
      backend.computePassDispatchBound(
        this,
        assertLiveResource(pipeline, 'GPUComputePassEncoder._dispatchBound', 'GPUComputePipeline'),
        bindGroup == null
          ? null
          : assertLiveResource(bindGroup, 'GPUComputePassEncoder._dispatchBound', 'GPUBindGroup'),
        x,
        y,
        z,
      );
    }

    dispatchWorkgroupsIndirect(indirectBuffer, indirectOffset = 0) {
      if (this._assertOpen('GPUComputePassEncoder.dispatchWorkgroupsIndirect')) return;
      assertIntegerInRange(indirectOffset, 'GPUComputePassEncoder.dispatchWorkgroupsIndirect', 'indirectOffset', NON_NEGATIVE_RANGE);
      if (indirectUseInvalid(this, this._encoder, 'GPUComputePassEncoder.dispatchWorkgroupsIndirect', indirectBuffer, indirectOffset, 12)) return;
      if (passSkipsCommand(this, this._encoder, 'GPUComputePassEncoder.dispatchWorkgroupsIndirect', indirectBuffer)) return;
      backend.computePassDispatchWorkgroupsIndirect(
        this,
        assertLiveResource(indirectBuffer, 'GPUComputePassEncoder.dispatchWorkgroupsIndirect', 'GPUBuffer'),
        indirectOffset,
      );
    }

    pushDebugGroup(groupLabel) {
      if (this._assertOpen('GPUComputePassEncoder.pushDebugGroup')) return;
      if (passInert(this)) return;
      backend.computePassPushDebugGroup(this, groupLabel);
    }
    popDebugGroup() {
      if (this._assertOpen('GPUComputePassEncoder.popDebugGroup')) return;
      if (passInert(this)) return;
      backend.computePassPopDebugGroup(this);
    }
    insertDebugMarker(markerLabel) {
      if (this._assertOpen('GPUComputePassEncoder.insertDebugMarker')) return;
      if (passInert(this)) return;
      backend.computePassInsertDebugMarker(this, markerLabel);
    }

    end() {
      if (this._assertOpen('GPUComputePassEncoder.end')) return;
      if (passInert(this)) {
        this._ended = true;
        return;
      }
      backend.computePassEnd(this);
      if (this._encoder._openPass === this) this._encoder._openPass = null;
    }
  }

  class DoeGPURenderPassEncoder {
    // Made for every submission: see WRAPPER_INTERNAL_FIELDS for why these are private.
    #encoder;
    #resourceOwner;
    #native;
    #ended;
    #pipeline;
    #bindGroups;
    #immediates;
    #vertexBuffers;
    #indexBuffer;
    get _encoder() { return this.#encoder; }
    set _encoder(value) { this.#encoder = value; }
    get _resourceOwner() { return this.#resourceOwner; }
    set _resourceOwner(value) { this.#resourceOwner = value; }
    get _native() { return this.#native; }
    set _native(value) { this.#native = value; }
    get _ended() { return this.#ended; }
    set _ended(value) { this.#ended = value; }
    get _pipeline() { return this.#pipeline; }
    set _pipeline(value) { this.#pipeline = value; }
    get _bindGroups() { return this.#bindGroups; }
    set _bindGroups(value) { this.#bindGroups = value; }
    get _immediates() { return this.#immediates; }
    set _immediates(value) { this.#immediates = value; }
    get _vertexBuffers() { return this.#vertexBuffers; }
    set _vertexBuffers(value) { this.#vertexBuffers = value; }
    get _indexBuffer() { return this.#indexBuffer; }
    set _indexBuffer(value) { this.#indexBuffer = value; }

    constructor(state, encoder) {
      this._encoder = encoder;
      this.label = '';
      initResource(this, 'GPURenderPassEncoder', encoder);
      backend.renderPassInit(this, state);
    }

    // True when the command must record nothing (see the compute pass).
    _assertOpen(path) {
      // On a lost device every call is inert, so state errors are not reported.
      if (isDeviceLost(this._encoder?._device)) return false;
      if (this._ended) return encoderEnded(this._encoder._device, `${path}: render pass is already ended`);
      if (this._encoder._finished) return encoderEnded(this._encoder._device, `${path}: command encoder is already finished`);
      if (typeof backend.renderPassAssertOpen === 'function') {
        backend.renderPassAssertOpen(this, path);
      }
      return false;
    }

    setPipeline(pipeline) {
      if (this._assertOpen('GPURenderPassEncoder.setPipeline')) return;
      if (passSkipsCommand(this, this._encoder, 'GPURenderPassEncoder.setPipeline', pipeline)) return;
      backend.renderPassSetPipeline(
        this,
        assertLiveResource(pipeline, 'GPURenderPassEncoder.setPipeline', 'GPURenderPipeline'),
      );
    }

    setBindGroup(index, bindGroup, dynamicOffsets, dynamicOffsetsDataStart, dynamicOffsetsDataLength) {
      const path = 'GPURenderPassEncoder.setBindGroup';
      if (this._assertOpen(path)) return;
      assertIntegerInRange(index, path, 'index', UINT32_RANGE);
      const offsets = normalizeDynamicOffsets(
        path,
        arguments.length,
        dynamicOffsets,
        dynamicOffsetsDataStart,
        dynamicOffsetsDataLength,
      );
      if (bindGroupIndexInvalid(this, this._encoder, path, index)) return;
      if (passSkipsCommand(this, this._encoder, path, bindGroup)) return;
      backend.renderPassSetBindGroup(this, index, normalizeBindGroup(bindGroup, path), offsets);
    }

    setImmediates(index, data, dataOffset = 0, size) {
      if (this._assertOpen('GPURenderPassEncoder.setImmediates')) return;
      assertIntegerInRange(index, 'GPURenderPassEncoder.setImmediates', 'index', UINT32_RANGE);
      if (passSkipsCommand(this, this._encoder, 'GPURenderPassEncoder.setImmediates')) return;
      backend.renderPassSetImmediates(
        this,
        index,
        normalizeImmediateDataInput(data, dataOffset, size, 'GPURenderPassEncoder.setImmediates'),
      );
    }

    setVertexBuffer(slot, buffer, offset = 0, size) {
      if (this._assertOpen('GPURenderPassEncoder.setVertexBuffer')) return;
      assertIntegerInRange(slot, 'GPURenderPassEncoder.setVertexBuffer', 'slot', UINT32_RANGE);
      assertIntegerInRange(offset, 'GPURenderPassEncoder.setVertexBuffer', 'offset', NON_NEGATIVE_RANGE);
      if (size !== undefined) {
        assertIntegerInRange(size, 'GPURenderPassEncoder.setVertexBuffer', 'size', NON_NEGATIVE_RANGE);
      }
      if (passSkipsCommand(this, this._encoder, 'GPURenderPassEncoder.setVertexBuffer', buffer)) return;
      backend.renderPassSetVertexBuffer(
        this,
        slot,
        assertLiveResource(buffer, 'GPURenderPassEncoder.setVertexBuffer', 'GPUBuffer'),
        offset,
        size,
      );
    }

    setIndexBuffer(buffer, format, offset = 0, size) {
      if (this._assertOpen('GPURenderPassEncoder.setIndexBuffer')) return;
      assertIntegerInRange(offset, 'GPURenderPassEncoder.setIndexBuffer', 'offset', NON_NEGATIVE_RANGE);
      if (size !== undefined) {
        assertIntegerInRange(size, 'GPURenderPassEncoder.setIndexBuffer', 'size', NON_NEGATIVE_RANGE);
      }
      if (passSkipsCommand(this, this._encoder, 'GPURenderPassEncoder.setIndexBuffer', buffer)) return;
      backend.renderPassSetIndexBuffer(
        this,
        assertLiveResource(buffer, 'GPURenderPassEncoder.setIndexBuffer', 'GPUBuffer'),
        format,
        offset,
        size,
      );
    }

    draw(vertexCount, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
      if (this._assertOpen('GPURenderPassEncoder.draw')) return;
      assertIntegerInRange(vertexCount, 'GPURenderPassEncoder.draw', 'vertexCount', UINT32_RANGE);
      assertIntegerInRange(instanceCount, 'GPURenderPassEncoder.draw', 'instanceCount', UINT32_RANGE);
      assertIntegerInRange(firstVertex, 'GPURenderPassEncoder.draw', 'firstVertex', UINT32_RANGE);
      assertIntegerInRange(firstInstance, 'GPURenderPassEncoder.draw', 'firstInstance', UINT32_RANGE);
      if (passSkipsCommand(this, this._encoder, 'GPURenderPassEncoder.draw')) return;
      backend.renderPassDraw(this, vertexCount, instanceCount, firstVertex, firstInstance);
    }

    drawIndexed(indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
      if (this._assertOpen('GPURenderPassEncoder.drawIndexed')) return;
      assertIntegerInRange(indexCount, 'GPURenderPassEncoder.drawIndexed', 'indexCount', UINT32_RANGE);
      assertIntegerInRange(instanceCount, 'GPURenderPassEncoder.drawIndexed', 'instanceCount', UINT32_RANGE);
      assertIntegerInRange(firstIndex, 'GPURenderPassEncoder.drawIndexed', 'firstIndex', UINT32_RANGE);
      assertIntegerInRange(firstInstance, 'GPURenderPassEncoder.drawIndexed', 'firstInstance', UINT32_RANGE);
      if (passSkipsCommand(this, this._encoder, 'GPURenderPassEncoder.drawIndexed')) return;
      backend.renderPassDrawIndexed(this, indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
    }

    drawIndirect(indirectBuffer, indirectOffset = 0) {
      if (this._assertOpen('GPURenderPassEncoder.drawIndirect')) return;
      assertIntegerInRange(indirectOffset, 'GPURenderPassEncoder.drawIndirect', 'indirectOffset', NON_NEGATIVE_RANGE);
      if (indirectUseInvalid(this, this._encoder, 'GPURenderPassEncoder.drawIndirect', indirectBuffer, indirectOffset, 16)) return;
      if (passSkipsCommand(this, this._encoder, 'GPURenderPassEncoder.drawIndirect', indirectBuffer)) return;
      backend.renderPassDrawIndirect(
        this,
        assertLiveResource(indirectBuffer, 'GPURenderPassEncoder.drawIndirect', 'GPUBuffer'),
        indirectOffset,
      );
    }

    drawIndexedIndirect(indirectBuffer, indirectOffset = 0) {
      if (this._assertOpen('GPURenderPassEncoder.drawIndexedIndirect')) return;
      assertIntegerInRange(indirectOffset, 'GPURenderPassEncoder.drawIndexedIndirect', 'indirectOffset', NON_NEGATIVE_RANGE);
      if (indirectUseInvalid(this, this._encoder, 'GPURenderPassEncoder.drawIndexedIndirect', indirectBuffer, indirectOffset, 20)) return;
      if (passSkipsCommand(this, this._encoder, 'GPURenderPassEncoder.drawIndexedIndirect', indirectBuffer)) return;
      backend.renderPassDrawIndexedIndirect(
        this,
        assertLiveResource(indirectBuffer, 'GPURenderPassEncoder.drawIndexedIndirect', 'GPUBuffer'),
        indirectOffset,
      );
    }

    setViewport(x, y, width, height, minDepth, maxDepth) {
      if (this._assertOpen('GPURenderPassEncoder.setViewport')) return;
      if (passInert(this)) return;
      backend.renderPassSetViewport(this, x, y, width, height, minDepth, maxDepth);
    }

    setScissorRect(x, y, width, height) {
      const path = 'GPURenderPassEncoder.setScissorRect';
      // GPUIntegerCoordinate is [EnforceRange] unsigned long: argument
      // conversion throws TypeError before the method runs.
      const rect = [x, y, width, height].map((value, index) => enforceRange(value, path, ['x', 'y', 'width', 'height'][index], UINT32_MAX));
      if (this._assertOpen(path)) return;
      if (passInert(this)) return;
      backend.renderPassSetScissorRect(this, ...rect);
    }

    setBlendConstant(color) {
      if (this._assertOpen('GPURenderPassEncoder.setBlendConstant')) return;
      if (color === undefined) failValidation('GPURenderPassEncoder.setBlendConstant', 'color is required');
      // GPUColor is a four-component sequence or an {r, g, b, a} dictionary.
      const { r, g, b, a } = normalizeGpuColor(color, 'GPURenderPassEncoder.setBlendConstant.color');
      if (passInert(this)) return;
      backend.renderPassSetBlendConstant(this, r, g, b, a);
    }

    setStencilReference(reference) {
      if (this._assertOpen('GPURenderPassEncoder.setStencilReference')) return;
      assertIntegerInRange(reference, 'GPURenderPassEncoder.setStencilReference', 'reference', UINT32_RANGE);
      if (passInert(this)) return;
      backend.renderPassSetStencilReference(this, reference);
    }

    beginOcclusionQuery(queryIndex) {
      if (this._assertOpen('GPURenderPassEncoder.beginOcclusionQuery')) return;
      assertIntegerInRange(queryIndex, 'GPURenderPassEncoder.beginOcclusionQuery', 'queryIndex', UINT32_RANGE);
      if (passInert(this)) return;
      backend.renderPassBeginOcclusionQuery(this, queryIndex);
    }

    endOcclusionQuery() {
      if (this._assertOpen('GPURenderPassEncoder.endOcclusionQuery')) return;
      if (passInert(this)) return;
      backend.renderPassEndOcclusionQuery(this);
    }

    pushDebugGroup(groupLabel) {
      if (this._assertOpen('GPURenderPassEncoder.pushDebugGroup') || passInert(this)) return;
      backend.renderPassPushDebugGroup(this, groupLabel);
    }
    popDebugGroup() {
      if (this._assertOpen('GPURenderPassEncoder.popDebugGroup') || passInert(this)) return;
      backend.renderPassPopDebugGroup(this);
    }
    insertDebugMarker(markerLabel) {
      if (this._assertOpen('GPURenderPassEncoder.insertDebugMarker') || passInert(this)) return;
      backend.renderPassInsertDebugMarker(this, markerLabel);
    }

    executeBundles(bundles) {
      const path = 'GPURenderPassEncoder.executeBundles';
      if (this._assertOpen(path)) return;
      const list = assertArray(bundles, path, 'bundles');
      if (passSkipsCommand(this, this._encoder, path, list.find(isInvalidResource),
        list.find((bundle) => bundle?._textureDestroyed === true))) return;
      backend.renderPassExecuteBundles(this, list);
    }

    end() {
      if (this._assertOpen('GPURenderPassEncoder.end')) return;
      if (passInert(this)) {
        this._ended = true;
        return;
      }
      backend.renderPassEnd(this);
      if (this._encoder._openPass === this) this._encoder._openPass = null;
    }
  }

  class DoeGPURenderBundle {
    constructor(native, owner) {
      this._native = native;
      this.label = '';
      initResource(this, 'GPURenderBundle', owner);
      // A collected bundle drops its native reference; a pass that executed it
      // retains it natively.
      releaseWhenCollected(this, native, backend.renderBundleDestroy);
    }

    destroy() {
      if (typeof backend.renderBundleDestroy !== 'function') {
        return;
      }
      destroyResource(this, (native) => backend.renderBundleDestroy(native));
    }
  }

  class DoeGPURenderBundleEncoder {
    constructor(state, device) {
      this._device = device;
      this._invalidMessage = null;
      this.label = '';
      initResource(this, 'GPURenderBundleEncoder', device);
      backend.renderBundleEncoderInit(this, state);
    }

    _assertOpen(path) {
      if (isDeviceLost(this._device)) return;
      assertLiveResource(this._device, path, 'GPUDevice');
      if (typeof backend.renderBundleEncoderAssertOpen === 'function') {
        backend.renderBundleEncoderAssertOpen(this, path);
      }
    }

    setPipeline(pipeline) {
      this._assertOpen('GPURenderBundleEncoder.setPipeline');
      if (passSkipsCommand(this, this, 'GPURenderBundleEncoder.setPipeline', pipeline)) return;
      backend.renderBundleEncoderSetPipeline(
        this,
        assertLiveResource(pipeline, 'GPURenderBundleEncoder.setPipeline', 'GPURenderPipeline'),
      );
    }

    setBindGroup(index, bindGroup, dynamicOffsets, dynamicOffsetsDataStart, dynamicOffsetsDataLength) {
      const path = 'GPURenderBundleEncoder.setBindGroup';
      this._assertOpen(path);
      assertIntegerInRange(index, path, 'index', UINT32_RANGE);
      const offsets = normalizeDynamicOffsets(
        path,
        arguments.length,
        dynamicOffsets,
        dynamicOffsetsDataStart,
        dynamicOffsetsDataLength,
      );
      if (bindGroupIndexInvalid(this, this, path, index)) return;
      if (passSkipsCommand(this, this, path, bindGroup)) return;
      backend.renderBundleEncoderSetBindGroup(this, index, normalizeBindGroup(bindGroup, path), offsets);
    }

    setImmediates(index, data, dataOffset = 0, size) {
      this._assertOpen('GPURenderBundleEncoder.setImmediates');
      assertIntegerInRange(index, 'GPURenderBundleEncoder.setImmediates', 'index', UINT32_RANGE);
      if (passSkipsCommand(this, this, 'GPURenderBundleEncoder.setImmediates')) return;
      backend.renderBundleEncoderSetImmediates(
        this,
        index,
        normalizeImmediateDataInput(data, dataOffset, size, 'GPURenderBundleEncoder.setImmediates'),
      );
    }

    setVertexBuffer(slot, buffer, offset = 0, size) {
      this._assertOpen('GPURenderBundleEncoder.setVertexBuffer');
      assertIntegerInRange(slot, 'GPURenderBundleEncoder.setVertexBuffer', 'slot', UINT32_RANGE);
      assertIntegerInRange(offset, 'GPURenderBundleEncoder.setVertexBuffer', 'offset', NON_NEGATIVE_RANGE);
      if (size !== undefined) {
        assertIntegerInRange(size, 'GPURenderBundleEncoder.setVertexBuffer', 'size', NON_NEGATIVE_RANGE);
      }
      if (passSkipsCommand(this, this, 'GPURenderBundleEncoder.setVertexBuffer', buffer)) return;
      backend.renderBundleEncoderSetVertexBuffer(
        this,
        slot,
        assertLiveResource(buffer, 'GPURenderBundleEncoder.setVertexBuffer', 'GPUBuffer'),
        offset,
        size,
      );
    }

    setIndexBuffer(buffer, format, offset = 0, size) {
      this._assertOpen('GPURenderBundleEncoder.setIndexBuffer');
      assertIntegerInRange(offset, 'GPURenderBundleEncoder.setIndexBuffer', 'offset', NON_NEGATIVE_RANGE);
      if (size !== undefined) {
        assertIntegerInRange(size, 'GPURenderBundleEncoder.setIndexBuffer', 'size', NON_NEGATIVE_RANGE);
      }
      if (passSkipsCommand(this, this, 'GPURenderBundleEncoder.setIndexBuffer', buffer)) return;
      backend.renderBundleEncoderSetIndexBuffer(
        this,
        assertLiveResource(buffer, 'GPURenderBundleEncoder.setIndexBuffer', 'GPUBuffer'),
        format,
        offset,
        size,
      );
    }

    draw(vertexCount, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
      this._assertOpen('GPURenderBundleEncoder.draw');
      assertIntegerInRange(vertexCount, 'GPURenderBundleEncoder.draw', 'vertexCount', UINT32_RANGE);
      assertIntegerInRange(instanceCount, 'GPURenderBundleEncoder.draw', 'instanceCount', UINT32_RANGE);
      assertIntegerInRange(firstVertex, 'GPURenderBundleEncoder.draw', 'firstVertex', UINT32_RANGE);
      assertIntegerInRange(firstInstance, 'GPURenderBundleEncoder.draw', 'firstInstance', UINT32_RANGE);
      if (passSkipsCommand(this, this, 'GPURenderBundleEncoder.draw')) return;
      backend.renderBundleEncoderDraw(this, vertexCount, instanceCount, firstVertex, firstInstance);
    }

    drawIndexed(indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
      this._assertOpen('GPURenderBundleEncoder.drawIndexed');
      assertIntegerInRange(indexCount, 'GPURenderBundleEncoder.drawIndexed', 'indexCount', UINT32_RANGE);
      assertIntegerInRange(instanceCount, 'GPURenderBundleEncoder.drawIndexed', 'instanceCount', UINT32_RANGE);
      assertIntegerInRange(firstIndex, 'GPURenderBundleEncoder.drawIndexed', 'firstIndex', UINT32_RANGE);
      assertIntegerInRange(firstInstance, 'GPURenderBundleEncoder.drawIndexed', 'firstInstance', UINT32_RANGE);
      if (passSkipsCommand(this, this, 'GPURenderBundleEncoder.drawIndexed')) return;
      backend.renderBundleEncoderDrawIndexed(this, indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
    }

    drawIndirect(indirectBuffer, indirectOffset = 0) {
      this._assertOpen('GPURenderBundleEncoder.drawIndirect');
      assertIntegerInRange(indirectOffset, 'GPURenderBundleEncoder.drawIndirect', 'indirectOffset', NON_NEGATIVE_RANGE);
      if (indirectUseInvalid(this, this, 'GPURenderBundleEncoder.drawIndirect', indirectBuffer, indirectOffset, 16)) return;
      if (passSkipsCommand(this, this, 'GPURenderBundleEncoder.drawIndirect', indirectBuffer)) return;
      backend.renderBundleEncoderDrawIndirect(
        this,
        assertLiveResource(indirectBuffer, 'GPURenderBundleEncoder.drawIndirect', 'GPUBuffer'),
        indirectOffset,
      );
    }

    drawIndexedIndirect(indirectBuffer, indirectOffset = 0) {
      this._assertOpen('GPURenderBundleEncoder.drawIndexedIndirect');
      assertIntegerInRange(indirectOffset, 'GPURenderBundleEncoder.drawIndexedIndirect', 'indirectOffset', NON_NEGATIVE_RANGE);
      if (indirectUseInvalid(this, this, 'GPURenderBundleEncoder.drawIndexedIndirect', indirectBuffer, indirectOffset, 20)) return;
      if (passSkipsCommand(this, this, 'GPURenderBundleEncoder.drawIndexedIndirect', indirectBuffer)) return;
      backend.renderBundleEncoderDrawIndexedIndirect(
        this,
        assertLiveResource(indirectBuffer, 'GPURenderBundleEncoder.drawIndexedIndirect', 'GPUBuffer'),
        indirectOffset,
      );
    }

    pushDebugGroup(groupLabel) {
      if (this._finished && passSkipsCommand(this, this, 'GPURenderBundleEncoder.pushDebugGroup')) return;
      if (passInert(this)) return;
      backend.renderBundleEncoderPushDebugGroup(this, groupLabel);
    }
    popDebugGroup() {
      if (this._finished && passSkipsCommand(this, this, 'GPURenderBundleEncoder.popDebugGroup')) return;
      if (passInert(this)) return;
      backend.renderBundleEncoderPopDebugGroup(this);
    }
    insertDebugMarker(markerLabel) {
      if (this._finished && passSkipsCommand(this, this, 'GPURenderBundleEncoder.insertDebugMarker')) return;
      if (passInert(this)) return;
      backend.renderBundleEncoderInsertDebugMarker(this, markerLabel);
    }

    finish(descriptor) {
      this._assertOpen('GPURenderBundleEncoder.finish');
      const device = this._device;
      if (this._finished && !isDeviceLost(device)) {
        deliverDeviceError(device, 'validation', new GPUValidationError('GPURenderBundleEncoder.finish: the render bundle encoder is already finished'));
        return markInvalid(new DoeGPURenderBundle(null, device), descriptor?.label);
      }
      if (isDeviceLost(device)) {
        this._finished = true;
        return markInvalid(new DoeGPURenderBundle(null, device), descriptor?.label);
      }
      const invalid = this._invalidMessage != null;
      const { result, errors } = collectDeviceErrors(device, () => {
        if (!invalid) {
          return backend.renderBundleEncoderFinish(
            this,
            descriptor === undefined ? undefined : assertObject(descriptor, 'GPURenderBundleEncoder.finish', 'descriptor'),
            classes,
          );
        }
        // An invalid encoder's native recording, if any, is finished and dropped.
        if (!this._invalid) {
          backend.renderBundleEncoderFinish(this, undefined, classes).destroy();
        }
        return null;
      });
      this._finished = true;
      reportFinishError(device, errors, this._invalidMessage);
      if (invalid || errors.length > 0) {
        result?.destroy?.();
        return markInvalid(new DoeGPURenderBundle(null, device), descriptor?.label);
      }
      result.label = descriptor?.label ?? '';
      // A bundle that names a destroyed texture fails the submission it runs in.
      if (this._submitError != null) result._textureDestroyed = true;
      return result;
    }
  }

  class DoeGPUCommandBuffer {
    // Made for every submission: see WRAPPER_INTERNAL_FIELDS for why these are private.
    #batched;
    #commands;
    #native;
    #submitted;
    #finalizerToken;
    #resourceOwner;
    #commandObjects;
    get _batched() { return this.#batched; }
    set _batched(value) { this.#batched = value; }
    get _commands() { return this.#commands; }
    set _commands(value) { this.#commands = value; }
    get _native() { return this.#native; }
    set _native(value) { this.#native = value; }
    get _submitted() { return this.#submitted; }
    set _submitted(value) { this.#submitted = value; }
    get _finalizerToken() { return this.#finalizerToken; }
    set _finalizerToken(value) { this.#finalizerToken = value; }
    get _resourceOwner() { return this.#resourceOwner; }
    set _resourceOwner(value) { this.#resourceOwner = value; }
    get _commandObjects() { return this.#commandObjects; }
    set _commandObjects(value) { this.#commandObjects = value; }

    constructor(state, owner) {
      this._batched = state?._batched === true;
      this._commands = Array.isArray(state?._commands) ? state._commands : [];
      this._native = this._batched ? null : (state?._native ?? null);
      this._submitted = false;
      this._finalizerToken = null;
      this.label = '';
      initResource(this, 'GPUCommandBuffer', owner);
      if (this._native != null && commandBufferFinalizer) {
        this._finalizerToken = {};
        commandBufferFinalizer.register(this, this._native, this._finalizerToken);
      }
    }

    destroy() {
      releaseCommandBuffer(this);
    }
  }

  // An encoder in the state finish() expects: open, not locked by a pass, its
  // device live. _assertOpen then reports nothing.
  function isPlainEncoder(encoder) {
    const device = encoder._device;
    return !_hasCommandEncoderAssertOpen && !encoder._finished
      && (encoder._openPass == null || encoder._openPass._ended)
      && (encoder._activePass == null || encoder._activePass._ended)
      && device != null && device._destroyed !== true && (device._lostInfo ?? null) === null;
  }

  function finishCheckedEncoder(encoder, descriptor) {
    const device = encoder._device;
    if (encoder._openPass !== null && !encoder._openPass._ended && !encoder._finished && !isDeviceLost(device)) {
      // A locked encoder (a pass still open) finishes into an invalid
      // command buffer with a validation error; it records nothing more.
      encoder._finished = true;
      deliverDeviceError(device, 'validation', new GPUValidationError('GPUCommandEncoder.finish: the command encoder has an open pass'));
      return markInvalid(new DoeGPUCommandBuffer({ _batched: true, _commands: [] }, device), descriptor?.label);
    }
    encoder._assertOpen('GPUCommandEncoder.finish');
    if (isDeviceLost(device)) {
      // A lost device's encoder finishes into an invalid command buffer
      // without touching the provider; no error is generated.
      encoder._finished = true;
      return markInvalid(new DoeGPUCommandBuffer({ _batched: true, _commands: [] }, device), descriptor?.label);
    }
    const ended = encoder._finished;
    if (encoder._assertOpen('GPUCommandEncoder.finish')) {
      // A locked encoder (open pass) is invalid and now ended; an ended one
      // already generated its error.
      encoder._finished = true;
      if (!ended) reportFinishError(device, [], encoder._invalidMessage);
      return markInvalid(new DoeGPUCommandBuffer({ _batched: true, _commands: [] }, device), descriptor?.label);
    }
    return finishRecordedCommands(encoder, descriptor);
  }

  // finish() of an open encoder: the provider records its commands, reporting
  // at most one error, and the result is a command buffer (invalid on error).
  function finishRecordedCommands(encoder, descriptor) {
    const device = encoder._device;
    dropDestroyedCopies(encoder);
    const { result: state, errors } = collectDeviceErrors(device, () =>
      backend.commandEncoderFinish(encoder, descriptor));
    reportFinishError(device, errors, encoder._invalidMessage);
    if (encoder._invalidMessage == null && errors.length === 0) {
      const cmdBuf = new classes.DoeGPUCommandBuffer(state, device);
      cmdBuf._commandObjects = encoder._commandObjects ?? null;
      encoder._commandObjects = null;
      cmdBuf.label = descriptor?.label ?? '';
      if (encoder._submitError != null) cmdBuf._submitError = encoder._submitError;
      return cmdBuf;
    }
    // An encoder that finished with an error, or was invalidated by an
    // invalid object, yields an invalid command buffer and drops its native
    // recording.
    if (state?._native != null && typeof backend.commandBufferDestroy === 'function') {
      backend.commandBufferDestroy(state._native);
    }
    return markInvalid(new DoeGPUCommandBuffer({ _batched: true, _commands: [] }, device), descriptor?.label);
  }

  class DoeGPUCommandEncoder {
    // Made for every submission: see WRAPPER_INTERNAL_FIELDS for why these are private.
    #device;
    #resourceOwner;
    #native;
    #commands;
    #commandObjects;
    #activePass;
    #openPass;
    #finished;
    #invalidMessage;
    #deferredError;
    #collectedRelease;
    get _device() { return this.#device; }
    set _device(value) { this.#device = value; }
    get _resourceOwner() { return this.#resourceOwner; }
    set _resourceOwner(value) { this.#resourceOwner = value; }
    get _native() { return this.#native; }
    set _native(value) { this.#native = value; }
    get _commands() { return this.#commands; }
    set _commands(value) { this.#commands = value; }
    get _commandObjects() { return this.#commandObjects; }
    set _commandObjects(value) { this.#commandObjects = value; }
    get _activePass() { return this.#activePass; }
    set _activePass(value) { this.#activePass = value; }
    get _openPass() { return this.#openPass; }
    set _openPass(value) { this.#openPass = value; }
    get _finished() { return this.#finished; }
    set _finished(value) { this.#finished = value; }
    get _invalidMessage() { return this.#invalidMessage; }
    set _invalidMessage(value) { this.#invalidMessage = value; }
    get _deferredError() { return this.#deferredError; }
    set _deferredError(value) { this.#deferredError = value; }
    get _collectedRelease() { return this.#collectedRelease; }
    set _collectedRelease(value) { this.#collectedRelease = value; }

    constructor(state, device) {
      this._device = device;
      this._invalidMessage = null;
      this._openPass = null;
      this.label = '';
      initResource(this, 'GPUCommandEncoder', device);
      backend.commandEncoderInit(this, state);
    }

    // True when the command must record nothing. A finished encoder is ended
    // (a validation error now); one with an open pass is locked, which
    // invalidates it so finish() reports the error.
    _assertOpen(path) {
      // On a lost device every call is inert, so state errors are not reported.
      if (isDeviceLost(this._device)) return false;
      assertLiveResource(this._device, path, 'GPUDevice');
      if (this._finished) return encoderEnded(this._device, `${path}: command encoder is already finished`);
      const activePass = this._activePass;
      if (activePass != null && !activePass._ended) {
        invalidateEncoder(this, `${path}: command encoder has an active pass`);
        return true;
      }
      if (typeof backend.commandEncoderAssertOpen === 'function') {
        backend.commandEncoderAssertOpen(this, path);
      }
      return false;
    }

    beginComputePass(descriptor) {
      const path = 'GPUCommandEncoder.beginComputePass';
      // An encoder that fails "validate the encoder state" returns a pass that
      // is already ended, so its end() is a validation error
      // (https://gpuweb.github.io/gpuweb/#dom-gpucommandencoder-begincomputepass).
      const stateInvalid = this._assertOpen(path);
      if (stateInvalid || encoderSkipsUse(this, path, descriptor?.timestampWrites?.querySet)) {
        const invalidPass = new DoeGPUComputePassEncoder(null, this);
        invalidPass._invalid = true;
        if (stateInvalid) invalidPass._ended = true;
        invalidPass.label = descriptor?.label ?? '';
        return invalidPass;
      }
      const pass = backend.commandEncoderBeginComputePass(this, descriptor, classes);
      pass.label = descriptor?.label ?? '';
      this._openPass = pass;
      return pass;
    }

    beginRenderPass(descriptor) {
      const passDescriptor = assertObject(descriptor, 'GPUCommandEncoder.beginRenderPass', 'descriptor');
      const named = renderPassDescriptorObjects(passDescriptor);
      // A GPUTexture attachment stands for its default view; an invalid one
      // must not reach createView, which would report a second error.
      const stateInvalid = this._assertOpen('GPUCommandEncoder.beginRenderPass');
      if (stateInvalid
        || encoderSkipsUse(this, 'GPUCommandEncoder.beginRenderPass', named.find(isInvalidResource))
        || destroyedResourceUse(this, 'GPUCommandEncoder.beginRenderPass', named)
        || renderPassDescriptorInvalid(this, passDescriptor)) {
        const invalidPass = new DoeGPURenderPassEncoder(null, this);
        invalidPass._invalid = true;
        if (stateInvalid) invalidPass._ended = true;
        invalidPass.label = passDescriptor.label ?? '';
        return invalidPass;
      }
      const pass = backend.commandEncoderBeginRenderPass(this, passDescriptor, classes);
      pass.label = passDescriptor.label ?? '';
      this._openPass = pass;
      return pass;
    }

    copyBufferToBuffer(src, srcOffsetOrDst, dstOrSize, dstOffsetOrUndefined, sizeOrUndefined) {
      if (Number.isSafeInteger(srcOffsetOrDst) && srcOffsetOrDst >= 0
        && Number.isSafeInteger(dstOffsetOrUndefined) && dstOffsetOrUndefined >= 0
        && Number.isSafeInteger(sizeOrUndefined) && sizeOrUndefined >= 0 && isPlainEncoder(this)
        && isPlainDeviceObject(this._device, src) && isPlainDeviceObject(this._device, dstOrSize)) {
        assertLiveResource(this._device, 'GPUCommandEncoder.copyBufferToBuffer', 'GPUDevice');
        retainCommandObjects(this, src, dstOrSize);
        backend.commandEncoderCopyBufferToBuffer(
          this, src._native, srcOffsetOrDst, dstOrSize._native, dstOffsetOrUndefined, sizeOrUndefined,
          src, dstOrSize);
        return;
      }
      copyBufferToBufferChecked(this, src, srcOffsetOrDst, dstOrSize, dstOffsetOrUndefined, sizeOrUndefined);
    }

    copyBufferToTexture(source, destination, copySize) {
      const path = 'GPUCommandEncoder.copyBufferToTexture';
      if (this._assertOpen(path)) return;
      const sourceObject = assertObject(source, 'GPUCommandEncoder.copyBufferToTexture', 'source');
      const destinationObject = assertObject(destination, 'GPUCommandEncoder.copyBufferToTexture', 'destination');
      const sizeObject = normalizeCopySize(copySize, 'GPUCommandEncoder.copyBufferToTexture');
      assertIntegerInRange(sourceObject.offset ?? 0, 'GPUCommandEncoder.copyBufferToTexture', 'source.offset', NON_NEGATIVE_RANGE);
      assertIntegerInRange(sizeObject.width, 'GPUCommandEncoder.copyBufferToTexture', 'copySize.width', UINT32_RANGE);
      assertIntegerInRange(sizeObject.height, 'GPUCommandEncoder.copyBufferToTexture', 'copySize.height', UINT32_RANGE);
      if (sizeObject.depthOrArrayLayers !== undefined) {
        assertIntegerInRange(sizeObject.depthOrArrayLayers, 'GPUCommandEncoder.copyBufferToTexture', 'copySize.depthOrArrayLayers', UINT32_RANGE);
      }
      if (encoderSkipsUse(this, path, sourceObject.buffer, destinationObject.texture)) return;
      backend.commandEncoderCopyBufferToTexture(
        this,
        {
          buffer: assertLiveResource(sourceObject.buffer, 'GPUCommandEncoder.copyBufferToTexture', 'GPUBuffer'),
          offset: sourceObject.offset ?? 0,
          bytesPerRow: assertOptionalStride(sourceObject.bytesPerRow, path, 'source.bytesPerRow'),
          rowsPerImage: assertOptionalStride(sourceObject.rowsPerImage, path, 'source.rowsPerImage'),
        },
        {
          texture: assertLiveResource(destinationObject.texture, 'GPUCommandEncoder.copyBufferToTexture', 'GPUTexture'),
          mipLevel: destinationObject.mipLevel ?? 0,
          origin: normalizeOrigin3D(destinationObject.origin, path, 'destination.origin'),
          aspect: destinationObject.aspect,
        },
        {
          width: sizeObject.width,
          height: sizeObject.height,
          depthOrArrayLayers: sizeObject.depthOrArrayLayers ?? 1,
        },
      );
    }

    copyTextureToBuffer(source, destination, copySize) {
      const path = 'GPUCommandEncoder.copyTextureToBuffer';
      if (this._assertOpen(path)) return;
      const sourceObject = assertObject(source, 'GPUCommandEncoder.copyTextureToBuffer', 'source');
      const destinationObject = assertObject(destination, 'GPUCommandEncoder.copyTextureToBuffer', 'destination');
      const sizeObject = normalizeCopySize(copySize, 'GPUCommandEncoder.copyTextureToBuffer');
      assertIntegerInRange(destinationObject.offset ?? 0, 'GPUCommandEncoder.copyTextureToBuffer', 'destination.offset', NON_NEGATIVE_RANGE);
      assertIntegerInRange(sizeObject.width, 'GPUCommandEncoder.copyTextureToBuffer', 'copySize.width', UINT32_RANGE);
      assertIntegerInRange(sizeObject.height, 'GPUCommandEncoder.copyTextureToBuffer', 'copySize.height', UINT32_RANGE);
      if (sizeObject.depthOrArrayLayers !== undefined) {
        assertIntegerInRange(sizeObject.depthOrArrayLayers, 'GPUCommandEncoder.copyTextureToBuffer', 'copySize.depthOrArrayLayers', UINT32_RANGE);
      }
      if (encoderSkipsUse(this, path, sourceObject.texture, destinationObject.buffer)) return;
      backend.commandEncoderCopyTextureToBuffer(
        this,
        {
          texture: assertLiveResource(sourceObject.texture, 'GPUCommandEncoder.copyTextureToBuffer', 'GPUTexture'),
          mipLevel: sourceObject.mipLevel ?? 0,
          origin: normalizeOrigin3D(sourceObject.origin, path, 'source.origin'),
          aspect: sourceObject.aspect,
        },
        {
          buffer: assertLiveResource(destinationObject.buffer, 'GPUCommandEncoder.copyTextureToBuffer', 'GPUBuffer'),
          offset: destinationObject.offset ?? 0,
          bytesPerRow: assertOptionalStride(destinationObject.bytesPerRow, path, 'destination.bytesPerRow'),
          rowsPerImage: assertOptionalStride(destinationObject.rowsPerImage, path, 'destination.rowsPerImage'),
        },
        {
          width: sizeObject.width,
          height: sizeObject.height,
          depthOrArrayLayers: sizeObject.depthOrArrayLayers ?? 1,
        },
      );
    }

    copyTextureToTexture(source, destination, copySize) {
      const path = 'GPUCommandEncoder.copyTextureToTexture';
      if (this._assertOpen(path)) return;
      const sourceObject = assertObject(source, 'GPUCommandEncoder.copyTextureToTexture', 'source');
      const destinationObject = assertObject(destination, 'GPUCommandEncoder.copyTextureToTexture', 'destination');
      const sizeObject = normalizeCopySize(copySize, 'GPUCommandEncoder.copyTextureToTexture');
      if (encoderSkipsUse(this, path, sourceObject.texture, destinationObject.texture)) return;
      backend.commandEncoderCopyTextureToTexture(
        this,
        {
          texture: assertLiveResource(sourceObject.texture, 'GPUCommandEncoder.copyTextureToTexture', 'GPUTexture'),
          mipLevel: sourceObject.mipLevel ?? 0,
          origin: normalizeOrigin3D(sourceObject.origin, path, 'source.origin'),
          aspect: sourceObject.aspect,
        },
        {
          texture: assertLiveResource(destinationObject.texture, 'GPUCommandEncoder.copyTextureToTexture', 'GPUTexture'),
          mipLevel: destinationObject.mipLevel ?? 0,
          origin: normalizeOrigin3D(destinationObject.origin, path, 'destination.origin'),
          aspect: destinationObject.aspect,
        },
        {
          width: sizeObject.width,
          height: sizeObject.height,
          depthOrArrayLayers: sizeObject.depthOrArrayLayers ?? 1,
        },
      );
    }

    clearBuffer(buffer, offset = 0, size) {
      if (this._assertOpen('GPUCommandEncoder.clearBuffer')) return;
      assertIntegerInRange(offset, 'GPUCommandEncoder.clearBuffer', 'offset', NON_NEGATIVE_RANGE);
      if (size !== undefined) {
        assertIntegerInRange(size, 'GPUCommandEncoder.clearBuffer', 'size', NON_NEGATIVE_RANGE);
      }
      if (encoderSkipsUse(this, 'GPUCommandEncoder.clearBuffer', buffer)) return;
      backend.commandEncoderClearBuffer(
        this,
        assertLiveResource(buffer, 'GPUCommandEncoder.clearBuffer', 'GPUBuffer'),
        offset,
        size,
      );
    }

    writeTimestamp(querySet, queryIndex) {
      if (this._assertOpen('GPUCommandEncoder.writeTimestamp')) return;
      if (encoderSkipsUse(this, 'GPUCommandEncoder.writeTimestamp', querySet)) return;
      const querySetNative = assertLiveResource(querySet, 'GPUCommandEncoder.writeTimestamp', 'GPUQuerySet');
      assertIntegerInRange(queryIndex, 'GPUCommandEncoder.writeTimestamp', 'queryIndex', UINT32_RANGE);
      if (queryIndex >= querySet.count) {
        invalidateEncoder(this, `GPUCommandEncoder.writeTimestamp: queryIndex ${queryIndex} exceeds querySet count ${querySet.count}`);
        return;
      }
      backend.commandEncoderWriteTimestamp(this, querySetNative, queryIndex);
    }

    resolveQuerySet(querySet, firstQuery, queryCount, destination, destinationOffset) {
      if (this._assertOpen('GPUCommandEncoder.resolveQuerySet')) return;
      if (encoderSkipsUse(this, 'GPUCommandEncoder.resolveQuerySet', querySet, destination)) return;
      const querySetNative = assertLiveResource(querySet, 'GPUCommandEncoder.resolveQuerySet', 'GPUQuerySet');
      assertIntegerInRange(firstQuery, 'GPUCommandEncoder.resolveQuerySet', 'firstQuery', UINT32_RANGE);
      assertIntegerInRange(queryCount, 'GPUCommandEncoder.resolveQuerySet', 'queryCount', POSITIVE_UINT32_RANGE);
      if (firstQuery + queryCount > querySet.count) {
        invalidateEncoder(this, `GPUCommandEncoder.resolveQuerySet: firstQuery ${firstQuery} + queryCount ${queryCount} exceeds querySet count ${querySet.count}`);
        return;
      }
      const destinationNative = assertLiveResource(destination, 'GPUCommandEncoder.resolveQuerySet', 'GPUBuffer');
      assertIntegerInRange(destinationOffset, 'GPUCommandEncoder.resolveQuerySet', 'destinationOffset', NON_NEGATIVE_RANGE);
      backend.commandEncoderResolveQuerySet(this, querySetNative, firstQuery, queryCount, destinationNative, destinationOffset);
    }

    pushDebugGroup(groupLabel) {
      if (isDeviceLost(this._device) || this._assertOpen('GPUCommandEncoder.pushDebugGroup')) return;
      backend.commandEncoderPushDebugGroup(this, groupLabel);
    }
    popDebugGroup() {
      if (isDeviceLost(this._device) || this._assertOpen('GPUCommandEncoder.popDebugGroup')) return;
      backend.commandEncoderPopDebugGroup(this);
    }
    insertDebugMarker(markerLabel) {
      if (isDeviceLost(this._device) || this._assertOpen('GPUCommandEncoder.insertDebugMarker')) return;
      backend.commandEncoderInsertDebugMarker(this, markerLabel);
    }

    finish(descriptor) {
      if (isPlainEncoder(this)) {
        assertLiveResource(this._device, 'GPUCommandEncoder.finish', 'GPUDevice');
        return finishRecordedCommands(this, descriptor);
      }
      return finishCheckedEncoder(this, descriptor);
    }
  }

  classes = {
    DoeGPUComputePassEncoder,
    DoeGPURenderPassEncoder,
    DoeGPURenderBundle,
    DoeGPURenderBundleEncoder,
    DoeGPUCommandBuffer,
    DoeGPUCommandEncoder,
  };
  for (const Wrapper of Object.values(classes)) hideInternalFields(Wrapper.prototype);
  return classes;
}

export {
  createEncoderClasses,
  dropDestroyedCopies,
};
