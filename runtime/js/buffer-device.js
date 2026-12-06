// Explicit WebGPU-shaped frontend for the independent JavaScript buffer core.
import { createDeviceErrors } from './device-errors.js';
import { createBufferCore, MAP_READ, MAP_WRITE, MAX_EXPERIMENT_BUFFER_BYTES } from './buffer-core.js';

function operationError(message) {
  return new DOMException(message, 'OperationError');
}

function checkRange(offset, size, limit) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % 8 ||
      !Number.isSafeInteger(size) || size < 0 || size % 4 || offset > limit || size > limit - offset) {
    throw operationError('Invalid mapped buffer offset or size');
  }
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

export function createBufferDevice(driver, createComputeSurface) {
  const target = new EventTarget();
  const errors = createDeviceErrors(target);
  const core = createBufferCore(driver, error => {
    errors.lose('unknown', error.message);
    queueMicrotask(() => shutdown());
  });
  const buffers = new WeakMap();
  const recordedBuffers = new WeakMap();
  const activeMaps = new Set();
  let closed = false;

  function assertOpen() {
    if (closed) throw operationError('Device has been destroyed');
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
    map.abort?.(new DOMException('Buffer mapping was cancelled', 'AbortError'));
    for (const { range, offset } of map.ranges) {
      if (!discard && map.mode === MAP_WRITE && range.byteLength) {
        map.bytes.set(new Uint8Array(range), offset - map.offset);
      }
      if (!range.detached) structuredClone(range, { transfer: [range] });
    }
    if (!discard && !state.invalid && map.mode === MAP_WRITE && map.bytes) {
      errors.track(core.commitMapping(state.handle, map.offset, map.bytes));
    }
  }

  function createBuffer({ size, usage, mappedAtCreation = false, label = '' }) {
    assertOpen();
    const bufferLabel = String(label);
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(usage) || usage < 0) {
      throw new TypeError('Invalid buffer size or usage');
    }
    if (mappedAtCreation && size % 4) throw new RangeError('Mapped buffer size must be a multiple of four');
    if (mappedAtCreation && size > MAX_EXPERIMENT_BUFFER_BYTES) throw new RangeError('Mapped allocation exceeds experimental limit');
    let handle, invalid = false;
    try { handle = core.createBuffer(size, usage, mappedAtCreation); }
    catch (error) {
      errors.capture(error);
      handle = { size, usage, destroy() {} };
      invalid = true;
    }
    const state = { handle, mapping: null, destroyed: false, invalid };
    if (mappedAtCreation) {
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
      async mapAsync(mode, offset = 0, length = size - offset) {
        assertOpen();
        try {
          if (state.invalid || state.destroyed || state.mapping || (mode !== MAP_READ && mode !== MAP_WRITE) || !(usage & mode)) {
            throw operationError('Buffer is unavailable for this mapping mode');
          }
          checkRange(offset, length, size);
        } catch (error) { errors.validation(error.message); throw error; }
        const map = { mode, offset, length, bytes: null, ranges: [], abort: null };
        state.mapping = map;
        activeMaps.add(state);
        try {
          const cancelled = new Promise((_, reject) => { map.abort = reject; });
          map.bytes = await Promise.race([errors.track(core.readBuffer(handle, offset, length, mode)), cancelled]);
          if (state.mapping !== map) throw new DOMException('Buffer mapping was cancelled', 'AbortError');
        } catch (error) {
          if (state.mapping === map) { state.mapping = null; activeMaps.delete(state); }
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

  const compute = createComputeSurface?.(core, buffer => {
    const state = bufferState(buffer);
    if (state.destroyed || state.invalid) throw operationError('Invalid storage buffer');
    return state.handle;
  }, assertOpen, errors);

  function createCommandEncoder({ label = '' } = {}) {
    assertOpen();
    const encoder = core.createCommandEncoder();
    const uses = new Set();
    let passOpen = false, finished = false, invalid = false;
    function assertRecording() {
      assertOpen();
      if (finished || passOpen) throw operationError('Encoder is finished or a pass is open');
    }
    function invalidateEncoder(error) {
      invalid = true;
      errors.validation(error.message);
    }
    function recordBufferOperation(action) {
      try { assertRecording(); action(); }
      catch (error) { invalidateEncoder(error); }
    }
    function beginPass() { assertRecording(); passOpen = true; }
    function endPass() {
      if (!passOpen) throw operationError('No open pass');
      passOpen = false;
    }
    function trackBuffer(buffer) {
      const state = bufferState(buffer);
      uses.add(state);
      return state.handle;
    }
    return {
      label: String(label),
      ...compute?.encoderMethods(encoder, trackBuffer, beginPass, endPass, invalidateEncoder),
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
        try { assertRecording(); }
        catch (error) { invalidateEncoder(error); }
        if (finished) return Object.freeze({});
        passOpen = false;
        const recording = encoder.finish(descriptor);
        finished = true;
        recordedBuffers.set(recording, { uses, invalid });
        return recording;
      },
    };
  }

  const queue = {
    writeBuffer(buffer, bufferOffset, data, dataOffset = 0, size) {
      assertOpen();
      const bytes = sourceView(data, dataOffset, size);
      try {
        const state = bufferState(buffer);
        if (state.mapping) throw operationError('Buffer is mapped or pending mapping');
        errors.track(core.writeBuffer(state.handle, bufferOffset, bytes));
      } catch (error) { errors.validation(error.message); }
    },
    submit(commands) {
      assertOpen();
      const recordings = [...commands];
      // Even a rejected submit consumes all the command buffers handed to it.
      const usages = recordings.map(recording => recordedBuffers.get(recording));
      for (const recording of recordings) recordedBuffers.delete(recording);
      try {
        for (const command of usages) {
          if (!command) throw operationError('Expected an unsubmitted command buffer on this device');
          if (command.invalid) throw operationError('Command buffer contains invalid operations');
          for (const state of command.uses) {
            if (state.mapping) throw operationError('A submitted buffer is mapped or pending mapping');
          }
        }
        errors.track(core.submitMany(recordings));
      } catch (error) { errors.validation(error.message); }
    },
    async onSubmittedWorkDone() { return core.onSubmittedWorkDone(); },
  };

  return Object.assign(target, {
    ...compute?.deviceMethods,
    ...(driver.diagnostics && { doeDiagnostics: () => driver.diagnostics() }),
    limits: Object.freeze({ maxBufferSize: MAX_EXPERIMENT_BUFFER_BYTES, maxComputeWorkgroupsPerDimension: 65535 }),
    createBuffer, createCommandEncoder, queue,
    destroy() {
      errors.lose('destroyed', 'Device was destroyed');
      shutdown();
    },
  });
}
