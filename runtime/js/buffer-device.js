// Explicit WebGPU-shaped frontend for the independent JavaScript buffer core.
import { createRenderBundles } from './render-bundle.js';
import { createRenderPass } from './render-device.js';
import { createTextureSurface } from './texture-device.js';
import { createDebugGroups } from './debug-groups.js';
import { createDeviceErrors } from './device-errors.js';
import { createBufferCore, MAP_READ, MAP_WRITE, MAX_EXPERIMENT_BUFFER_BYTES } from './buffer-core.js';

export const DEFAULT_JS_LIMITS = Object.freeze({
  maxTextureDimension1D: 8192,
  maxTextureDimension2D: 8192,
  maxTextureDimension3D: 2048,
  maxTextureArrayLayers: 256,
  maxBindGroups: 4,
  maxBindGroupsPlusVertexBuffers: 24,
  maxBindingsPerBindGroup: 1000,
  maxDynamicUniformBuffersPerPipelineLayout: 8,
  maxDynamicStorageBuffersPerPipelineLayout: 4,
  maxSampledTexturesPerShaderStage: 16,
  maxSamplersPerShaderStage: 16,
  maxStorageBuffersInFragmentStage: 8,
  maxStorageBuffersInVertexStage: 8,
  maxStorageBuffersPerShaderStage: 8,
  maxStorageTexturesInFragmentStage: 4,
  maxStorageTexturesInVertexStage: 4,
  maxStorageTexturesPerShaderStage: 4,
  maxUniformBuffersPerShaderStage: 12,
  maxUniformBufferBindingSize: 65536,
  maxStorageBufferBindingSize: 134217728,
  minUniformBufferOffsetAlignment: 256,
  minStorageBufferOffsetAlignment: 256,
  maxVertexBuffers: 8,
  maxBufferSize: MAX_EXPERIMENT_BUFFER_BYTES,
  maxVertexAttributes: 16,
  maxVertexBufferArrayStride: 2048,
  maxInterStageShaderVariables: 16,
  maxColorAttachments: 8,
  maxColorAttachmentBytesPerSample: 32,
  maxComputeWorkgroupStorageSize: 16384,
  maxComputeInvocationsPerWorkgroup: 256,
  maxComputeWorkgroupSizeX: 256,
  maxComputeWorkgroupSizeY: 256,
  maxComputeWorkgroupSizeZ: 64,
  maxComputeWorkgroupsPerDimension: 65535,
});

function operationError(message, name = 'OperationError') {
  const error = new DOMException(message, name);
  if (typeof error.stack !== 'string') Error.captureStackTrace(error, operationError);
  return error;
}

function checkRange(offset, size, limit) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % 8 ||
      !Number.isSafeInteger(size) || size < 0 || size % 4 || offset > limit || size > limit - offset) {
    throw operationError('Invalid mapped buffer offset or size');
  }
}

function commandBufferLabel(descriptor) {
  if (descriptor != null && (typeof descriptor !== 'object' || Array.isArray(descriptor))) {
    throw new TypeError('Invalid command buffer descriptor');
  }
  const value = descriptor?.label;
  return value === undefined ? '' : `${value}`.toWellFormed();
}

function sourceView(data, offset, size) {
  const view = ArrayBuffer.isView(data);
  if (!view && !(data instanceof ArrayBuffer) && !(data instanceof SharedArrayBuffer)) {
    throw new TypeError('Expected an ArrayBuffer or ArrayBuffer view');
  }
  const unit = view ? data.BYTES_PER_ELEMENT ?? 1 : 1;
  const length = data.byteLength / unit;
  const count = size === undefined ? length - offset : size;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(count) || offset < 0 ||
      count < 0 || offset > length || count > length - offset || (count * unit) % 4) {
    throw operationError('Invalid writeBuffer source range');
  }
  const bytes = new Uint8Array(view ? data.buffer : data, (view ? data.byteOffset : 0) + offset * unit, count * unit);
  return bytes.buffer instanceof SharedArrayBuffer ? bytes.slice() : bytes;
}

// The core observes asynchronous driver failures and reports them at queue fences.
function observe(promise) { promise.catch(() => {}); }

const deviceKey = Symbol();
export class GPUDevice extends EventTarget {
  constructor(key) {
    super();
    if (key !== deviceKey) throw new TypeError('GPUDevice requires an adapter');
  }
}

export function createBufferDevice(driver, createComputeSurface) {
  const target = new GPUDevice(deviceKey);
  const errors = createDeviceErrors(target);
  const core = createBufferCore(driver, error => {
    errors.lose('unknown', error.message);
    queueMicrotask(() => shutdown());
  });
  const buffers = new WeakMap();
  const recordedBuffers = new WeakMap();
  const activeMaps = new Set();
  let closed = false;
  let lastSubmittedWork = Promise.resolve();

  function isClosedOrLost() {
    return closed || errors.isLost();
  }

  function assertOpen() {
    if (isClosedOrLost()) throw operationError('Device has been destroyed');
  }

  function bufferState(buffer) {
    const state = buffers.get(buffer);
    if (!state) throw operationError('Expected a buffer from this device');
    return state;
  }

  function shutdown() {
    if (closed) return;
    closed = true;
    for (const state of activeMaps) unmap(state, true);
    observe(core.close());
  }

  function unmap(state, discard = false) {
    const map = state.mapping;
    if (!map) return;
    state.mapping = null;
    activeMaps.delete(state);
    map.abort?.(operationError('Buffer mapping was cancelled', 'AbortError'));
    for (const { range, offset } of map.ranges) {
      if (!discard && map.mode === MAP_WRITE && range.byteLength) {
        map.bytes.set(new Uint8Array(range), offset - map.offset);
      }
      if (!range.detached) structuredClone(range, { transfer: [range] });
    }
    if (!discard && !state.invalid && !isClosedOrLost() && map.mode === MAP_WRITE && map.bytes) {
      errors.track(core.commitMapping(state.handle, map.offset, map.bytes));
    }
  }

  function createBuffer(descriptor) {
    if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
      throw new TypeError('Invalid buffer descriptor');
    }
    const { size, usage, mappedAtCreation = false, label = '' } = descriptor;
    const bufferLabel = String(label);
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(usage) || usage < 0) {
      throw new TypeError('Invalid buffer size or usage');
    }
    const mappedCreation = Boolean(mappedAtCreation);
    if (mappedCreation && size % 4) throw new RangeError('Mapped buffer size must be a multiple of four');
    if (mappedCreation && size > MAX_EXPERIMENT_BUFFER_BYTES) throw new RangeError('Mapped allocation exceeds experimental limit');
    let handle, invalid = false;
    if (isClosedOrLost()) {
      handle = { size, usage, destroy() {} };
      invalid = true;
    } else {
      try { handle = core.createBuffer(size, usage, mappedCreation); }
      catch (error) {
        errors.capture(error);
        handle = { size, usage, destroy() {} };
        invalid = true;
      }
    }
    const state = { handle, mapping: null, destroyed: false, invalid };
    if (mappedCreation) {
      try {
        state.mapping = { mode: MAP_WRITE, offset: 0, length: size, bytes: new Uint8Array(size), ranges: [] };
        activeMaps.add(state);
      } catch (error) {
        handle.destroy();
        throw error;
      }
    }
    const buffer = {
      label: bufferLabel,
      get size() { return handle.size; },
      get usage() { return handle.usage; },
      get mapState() { return !state.mapping ? 'unmapped' : state.mapping.bytes ? 'mapped' : 'pending'; },
      async mapAsync(mode, offset = 0, length) {
        if (!Number.isSafeInteger(mode) || mode < 0) throw new TypeError('Invalid mapAsync mode');
        if (!Number.isSafeInteger(offset) || offset < 0) throw new TypeError('Invalid mapAsync offset');
        if (length === undefined) length = Math.max(0, size - offset);
        if (!Number.isSafeInteger(length) || length < 0) throw new TypeError('Invalid mapAsync size');
        if (isClosedOrLost()) {
          throw operationError('Buffer mapping was cancelled', 'AbortError');
        }
        if (state.mapping) {
          const error = operationError('Buffer is already mapped or has a pending map');
          errors.validation(error.message);
          throw error;
        }
        let validationError;
        try {
          if (state.invalid || state.destroyed || (mode !== MAP_READ && mode !== MAP_WRITE) || !(usage & mode)) {
            throw operationError('Buffer is unavailable for this mapping mode');
          }
          checkRange(offset, length, size);
        } catch (error) {
          errors.validation(error.message);
          validationError = error;
        }
        const map = { mode, offset, length, bytes: null, ranges: [], abort: null };
        state.mapping = map;
        activeMaps.add(state);
        try {
          const cancelled = new Promise((_, reject) => { map.abort = reject; });
          const work = validationError ? Promise.reject(validationError) : errors.track(core.readBuffer(handle, offset, length, mode));
          map.bytes = await Promise.race([work, cancelled]);
          if (state.mapping !== map || isClosedOrLost()) throw operationError('Buffer mapping was cancelled', 'AbortError');
        } catch (error) {
          // A synchronous unmap or destroy wins over device-timeline failure,
          // including a validation error already attributed to its error scope.
          if (state.mapping !== map) throw operationError('Buffer mapping was cancelled', 'AbortError');
          state.mapping = null;
          activeMaps.delete(state);
          throw error;
        } finally {
          map.abort = null;
        }
      },
      getMappedRange(offset = 0, length = size - offset) {
        const map = state.mapping;
        if (!map?.bytes) throw operationError('Buffer is not mapped');
        checkRange(offset, length, size);
        const end = offset + length;
        if (offset < map.offset || end > map.offset + map.length ||
            map.ranges.some(r => offset < r.end && r.offset < end)) {
          throw operationError('Mapped range is outside the mapping or overlaps an existing range');
        }
        const range = map.bytes.slice(offset - map.offset, end - map.offset).buffer;
        map.ranges.push({ offset, end, range });
        return range;
      },
      unmap() { unmap(state); },
      destroy() {
        if (state.destroyed) return;
        state.destroyed = true;
        unmap(state, true);
        handle.destroy();
      },
    };
    buffers.set(buffer, state);
    return buffer;
  }

  const textures = core.createTexture ? createTextureSurface(core, errors, assertOpen) : null;
  const compute = createComputeSurface?.(core, resource => {
    const binding = buffers.has(resource) ? { buffer: resource } : resource;
    const state = bufferState(binding?.buffer);
    if (state.invalid) throw operationError('Invalid buffer binding');
    return { binding, handle: state.handle };
  }, assertOpen, errors);

  const bundles = compute?.renderMethods && createRenderBundles(compute.renderMethods, bufferState, errors);

  function createCommandEncoder(descriptor = {}) {
    if (descriptor !== undefined && descriptor !== null && (typeof descriptor !== 'object' || Array.isArray(descriptor))) {
      throw new TypeError('Invalid command encoder descriptor');
    }
    const encoderLabel = String(descriptor?.label ?? '');
    if (isClosedOrLost()) {
      let finished = false;
      const inertPass = () => ({
        label: '',
        pushDebugGroup() {},
        popDebugGroup() {},
        insertDebugMarker() {},
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        ...(compute?.renderMethods && { setVertexBuffer() {}, setIndexBuffer() {}, draw() {}, drawIndexed() {}, drawIndirect() {}, drawIndexedIndirect() {}, executeBundles() {},
          setViewport() {}, setScissorRect() {}, setBlendConstant() {}, setStencilReference() {} }),
        end() {},
      });
      return {
        label: encoderLabel,
        pushDebugGroup() {},
        popDebugGroup() {},
        insertDebugMarker() {},
        ...(compute && { beginComputePass: inertPass }),
        ...(core.supportsRenderPass && { beginRenderPass: inertPass }),
        ...(textures && { copyTextureToBuffer() {}, copyBufferToTexture() {}, copyTextureToTexture() {} }),
        clearBuffer() {},
        copyBufferToBuffer() {},
        finish(finishDescriptor) {
          const label = commandBufferLabel(finishDescriptor);
          if (finished) return { label };
          finished = true;
          const recording = { label };
          recordedBuffers.set(recording, { uses: new Set(), invalid: 'Device has been destroyed' });
          return recording;
        },
      };
    }
    const encoder = core.createCommandEncoder();
    const uses = new Set();
    let passOpen = false, finished = false, invalid = null;
    function assertRecording() {
      assertOpen();
      if (finished || passOpen) throw operationError('Encoder is finished or a pass is open');
    }
    function invalidateEncoder(error) {
      if (isClosedOrLost()) return;
      if (finished) errors.validation(error.message);
      else invalid ??= error.message;
    }
    function recordBufferOperation(action) {
      if (isClosedOrLost()) return;
      try { assertRecording(); action(); }
      catch (error) { invalidateEncoder(error); }
    }
    const debug = createDebugGroups(recordBufferOperation);
    function beginPass() { assertRecording(); passOpen = true; }
    function endPass() {
      if (isClosedOrLost()) return;
      if (!passOpen) throw operationError('No open pass');
      passOpen = false;
    }
    function trackBuffer(buffer) {
      const state = bufferState(buffer);
      if (state.invalid) throw operationError('Invalid buffer in command encoder');
      uses.add(state);
      return state.handle;
    }
    return {
      label: encoderLabel,
      ...debug.methods,
      ...compute?.encoderMethods(encoder, trackBuffer, beginPass, endPass, invalidateEncoder),
      ...(core.supportsRenderPass && {
        beginRenderPass(descriptor) {
          return createRenderPass(descriptor, textures.renderView, encoder, beginPass, endPass, invalidateEncoder,
            compute?.renderMethods, trackBuffer, target.limits.maxTextureDimension2D, bundles);
        },
      }),
      ...(textures && {
        copyTextureToTexture(src, dst, size) { recordBufferOperation(() => textures.encodeTextureCopy(encoder, src, dst, size)); },
        copyTextureToBuffer(src, dst, size) { recordBufferOperation(() => textures.encode(encoder, trackBuffer, src, dst, size, false)); },
        copyBufferToTexture(src, dst, size) { recordBufferOperation(() => textures.encode(encoder, trackBuffer, src, dst, size, true)); },
      }),
      clearBuffer(buffer, offset = 0, size) {
        recordBufferOperation(() => {
          const state = bufferState(buffer);
          encoder.clearBuffer(state.handle, offset, size);
          uses.add(state);
        });
      },
      copyBufferToBuffer(source, sourceOffset, destination, destinationOffset, size) {
        if (arguments.length <= 3) {
          size = destination;
          destination = sourceOffset;
          sourceOffset = destinationOffset = 0;
        }
        recordBufferOperation(() => {
          const src = bufferState(source), dst = bufferState(destination);
          if (size === undefined) size = src.handle.size - sourceOffset;
          encoder.copyBufferToBuffer(src.handle, sourceOffset, dst.handle, destinationOffset, size);
          uses.add(src);
          uses.add(dst);
        });
      },
      finish(descriptor) {
        const label = commandBufferLabel(descriptor);
        if (isClosedOrLost()) {
          if (finished) return { label };
          finished = true;
          const recording = { label };
          recordedBuffers.set(recording, { uses, invalid: 'Device has been destroyed' });
          return recording;
        }
        try { assertRecording(); debug.finish(); }
        catch (error) { invalidateEncoder(error); }
        if (finished) return { label };
        if (invalid) errors.validation(invalid);
        passOpen = false;
        const recording = encoder.finish(label);
        finished = true;
        recordedBuffers.set(recording, { uses, invalid });
        return recording;
      },
    };
  }

  const queue = {
    ...(textures && { writeTexture: textures.writeTexture }),
    writeBuffer(buffer, bufferOffset, data, dataOffset = 0, size) {
      if (!Number.isSafeInteger(bufferOffset) || bufferOffset < 0) {
        if (!isClosedOrLost()) {
          const bytes = sourceView(data, dataOffset, size);
          void bytes;
        }
        throw new TypeError('Invalid writeBuffer bufferOffset');
      }
      const bytes = sourceView(data, dataOffset, size);
      if (isClosedOrLost()) return;
      try {
        const state = bufferState(buffer);
        if (state.mapping) throw operationError('Buffer is mapped or pending mapping');
        errors.track(core.writeBuffer(state.handle, bufferOffset, bytes));
      } catch (error) { errors.validation(error.message); }
    },
    submit(commands) {
      const recordings = [...commands];
      // Even a rejected submit consumes all the command buffers handed to it.
      const usages = recordings.map(recording => recordedBuffers.get(recording));
      for (const recording of recordings) recordedBuffers.delete(recording);
      if (isClosedOrLost()) return;
      try {
        for (const command of usages) {
          if (!command) throw operationError('Expected an unsubmitted command buffer on this device');
          if (command.invalid) throw operationError('Command buffer contains invalid operations');
          for (const state of command.uses) {
            if (state.destroyed || state.mapping) throw operationError('A submitted buffer is destroyed or mapped');
          }
        }
        const pending = errors.track(core.submitMany(recordings));
        lastSubmittedWork = pending.catch(() => {});
      } catch (error) {
        if (error.name === 'OperationError') errors.validation(error.message);
        else errors.capture(error);
      }
    },
    async onSubmittedWorkDone() {
      if (isClosedOrLost()) {
        await lastSubmittedWork;
        return;
      }
      const pending = core.onSubmittedWorkDone();
      lastSubmittedWork = pending.catch(() => {});
      try {
        await pending;
      } catch (error) {
        if (!isClosedOrLost()) throw error;
      }
    },
  };

  Object.defineProperty(target, 'limits', {
    value: DEFAULT_JS_LIMITS,
    enumerable: true,
    configurable: true,
  });

  return Object.assign(target, {
    ...compute?.deviceMethods,
    ...(bundles && { createRenderBundleEncoder: bundles.createRenderBundleEncoder }),
    ...(textures && { createTexture: textures.createTexture, createSampler: textures.createSampler }),
    ...(driver.diagnostics && { doeDiagnostics: () => driver.diagnostics() }),
    createBuffer, createCommandEncoder, queue,
    destroy() {
      errors.lose('destroyed', 'Device was destroyed');
      shutdown();
    },
  });
}
