// GPUBuffer: creation, mapping state and mapped ranges.
import { DRIVER_ERROR } from './driver-contract.js';
import { requireUsable } from './gpu-core.js';
import { GPUBufferUsage, GPUMapMode } from './gpu-constants.js';
import { abortError, failValidation, operationError } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, stateOf } from './gpu-object.js';
import { protectRange } from './gpu-range-pool.js';
import { requireArguments, required, toDictionary, toLabel, toU32, toU64 } from './webidl.js';

const { MAP_READ, MAP_WRITE, COPY_SRC, COPY_DST, INDIRECT, QUERY_RESOLVE, STORAGE } = GPUBufferUsage;
const ALL_USAGES = Object.values(GPUBufferUsage).reduce((all, bit) => all | bit, 0);
const SIZE_ALIGNMENT = 4;
const MAP_OFFSET_ALIGNMENT = 8;
// Larger ArrayBuffers cannot be allocated by the JavaScript engines this runs on.
const MAX_ARRAY_BUFFER = 2 ** 33;

/** Buffer state while no mapping, a pending mapping, or an active mapping exists. */
const MAP_STATE = Object.freeze({ UNMAPPED: 'unmapped', PENDING: 'pending', MAPPED: 'mapped' });

/** Remember a mapped buffer for device.destroy(), without keeping a dropped buffer alive. */
function trackMapped(state) {
  state.weakRef ??= new WeakRef(state);
  state.device.mappedBuffers.add(state.weakRef);
}

function unmapAll(core) {
  for (const reference of [...core.mappedBuffers]) {
    const state = reference.deref();
    if (state !== undefined) unmap(state, false);
  }
  core.mappedBuffers.clear();
}

function validateDescriptor(core, { size, usage }) {
  if (usage === 0 || (usage & ~ALL_USAGES) !== 0) {
    failValidation('descriptor.usage', `0x${usage.toString(16)} is not a valid usage`);
  }
  if ((usage & MAP_READ) !== 0 && (usage & ~(MAP_READ | COPY_DST)) !== 0) {
    failValidation('descriptor.usage', 'MAP_READ can only be combined with COPY_DST');
  }
  if ((usage & MAP_WRITE) !== 0 && (usage & ~(MAP_WRITE | COPY_SRC)) !== 0) {
    failValidation('descriptor.usage', 'MAP_WRITE can only be combined with COPY_SRC');
  }
  if (size > core.limits.maxBufferSize) {
    failValidation('descriptor.size', `${size} is larger than maxBufferSize (${core.limits.maxBufferSize})`);
  }
}

/** Usages the driver sees. The frontend's own compute passes read or write some buffers as storage. */
function driverUsage(core, usage) {
  const convertsTimestamps = (usage & QUERY_RESOLVE) !== 0 && core.driver.traits.timestampPeriod !== 1;
  return (usage & INDIRECT) !== 0 || convertsTimestamps ? usage | STORAGE : usage;
}

class GPUBuffer extends GPUObjectBase {
  get size() { return stateOf(this, KIND.BUFFER).size; }
  get usage() { return stateOf(this, KIND.BUFFER).usage; }
  get mapState() { return stateOf(this, KIND.BUFFER).mapState; }

  mapAsync(mode, offset = 0, size = undefined) {
    // A promise-returning operation reports conversion failures by rejecting.
    try {
      const state = stateOf(this, KIND.BUFFER);
      requireArguments(arguments.length, 1, 'mapAsync');
      return mapBuffer(
        state,
        toU32(mode, 'mode'),
        toU64(offset, 'offset'),
        size === undefined ? undefined : toU64(size, 'size')
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }

  getMappedRange(offset = 0, size = undefined) {
    return mappedRange(
      stateOf(this, KIND.BUFFER),
      toU64(offset, 'offset'),
      size === undefined ? undefined : toU64(size, 'size')
    );
  }

  unmap() { unmap(stateOf(this, KIND.BUFFER)); }

  destroy() {
    const state = stateOf(this, KIND.BUFFER);
    unmap(state, false);
    if (state.destroyed) return;
    state.destroyed = true;
    state.device.resourceEpoch++;
    // Bind groups the engine made for its own passes over this buffer. No work that needs them can be submitted now.
    for (const groups of state.internalGroups?.values() ?? []) {
      for (const group of groups.values()) state.device.releaseNow(state, 'releaseBindGroup', group);
    }
    state.internalGroups = null;
    if (state.native !== null) state.device.releaseNow(state, 'destroyBuffer', state.native);
  }
}
defineInterface(GPUBuffer);

function createBuffer(core, rawDescriptor) {
  const raw = toDictionary(rawDescriptor, 'descriptor');
  const label = toLabel(raw);
  const mappedAtCreation = Boolean(raw.mappedAtCreation);
  const size = toU64(required(raw.size, 'descriptor.size'), 'descriptor.size');
  const usage = toU32(required(raw.usage, 'descriptor.usage'), 'descriptor.usage');
  if (mappedAtCreation && size % SIZE_ALIGNMENT !== 0) {
    throw new RangeError('descriptor.size: must be a multiple of 4 when mapped');
  }
  if (mappedAtCreation && size > MAX_ARRAY_BUFFER) throw new RangeError(`descriptor.size: cannot map ${size} bytes`);
  const state = {
    kind: KIND.BUFFER, label, device: core, valid: false, native: null, size, usage, destroyed: false,
    mapState: mappedAtCreation ? MAP_STATE.MAPPED : MAP_STATE.UNMAPPED,
    mapping: mappedAtCreation ? { mode: GPUMapMode.WRITE, offset: 0, size, ranges: [], atCreation: true } : null,
    pendingMap: null, weakRef: null,
  };
  if (mappedAtCreation) trackMapped(state);
  if (core.isLost) return new GPUBuffer(CONSTRUCT, state);
  try {
    const descriptor = { label, size, usage, mappedAtCreation };
    validateDescriptor(core, descriptor);
    descriptor.usage = driverUsage(core, usage);
    state.native = core.driver.createBuffer(descriptor);
    state.valid = true;
    core.releaseWhenUnused(state, 'destroyBuffer', state.native);
  } catch (error) {
    core.capture(error);
  }
  return new GPUBuffer(CONSTRUCT, state);
}

/** What keeps a buffer from being mapped, or null. */
function mapProblem(state, mode, offset, size) {
  if (!state.valid) return 'the buffer is invalid';
  if (state.destroyed) return 'the buffer is destroyed';
  if (offset % MAP_OFFSET_ALIGNMENT !== 0) return 'offset must be a multiple of 8';
  if (size % SIZE_ALIGNMENT !== 0) return 'size must be a multiple of 4';
  if (offset + size > state.size || size < 0) return 'the range is outside the buffer';
  if (mode === GPUMapMode.READ) return (state.usage & MAP_READ) !== 0 ? null : 'mode READ needs the MAP_READ usage';
  if (mode === GPUMapMode.WRITE) return (state.usage & MAP_WRITE) !== 0 ? null : 'mode WRITE needs the MAP_WRITE usage';
  return 'mode must be exactly READ or WRITE';
}

function mapBuffer(state, mode, offset, requestedSize) {
  const core = state.device;
  if (state.mapState !== MAP_STATE.UNMAPPED) {
    const progress = state.mapState === MAP_STATE.PENDING ? 'being mapped' : 'mapped';
    const message = `mapAsync: the buffer is already ${progress}`;
    core.report('validation', message);
    return Promise.reject(operationError(message));
  }
  const size = requestedSize ?? Math.max(0, state.size - offset);
  const problem = offset > state.size ? 'the range is outside the buffer' : mapProblem(state, mode, offset, size);
  return new Promise((resolve, reject) => {
    const pending = { cancel: null };
    const settle = () => {
      if (state.pendingMap !== pending) return false;
      state.pendingMap = null;
      core.pendingMaps.delete(pending.cancel);
      return true;
    };
    pending.cancel = message => {
      if (!settle()) return;
      state.mapState = MAP_STATE.UNMAPPED;
      reject(abortError(message));
    };
    state.pendingMap = pending;
    state.mapState = MAP_STATE.PENDING;
    core.pendingMaps.add(pending.cancel);
    // Refusals come after the app's own code, so unmap() can still win, and before any onSubmittedWorkDone() it asks for next.
    if (core.isLost) {
      queueMicrotask(() => pending.cancel('The device is lost'));
      return;
    }
    if (problem !== null) {
      core.report('validation', `mapAsync: ${problem}`);
      queueMicrotask(() => {
        if (!settle()) return;
        state.mapState = MAP_STATE.UNMAPPED;
        reject(operationError(`mapAsync: ${problem}`));
      });
      return;
    }
    core.resourceEpoch++;
    core.driver.mapBuffer(state.native, mode, offset, size).then(() => {
      if (!settle()) {
        // Cancelled by unmap(). A destroyed buffer's mapping went with it.
        if (!state.destroyed && !core.isClosed) core.driver.unmapBuffer(state.native);
        return;
      }
      state.mapState = MAP_STATE.MAPPED;
      state.mapping = { mode, offset, size, ranges: [], atCreation: false };
      trackMapped(state);
      resolve();
    }, error => {
      if (error?.code === DRIVER_ERROR.DEVICE_LOST) core.lose('unknown', error.message);
      pending.cancel(error.message);
    });
  });
}

function mappedRange(state, offset, requestedSize) {
  const { mapping } = state;
  if (mapping === null) throw operationError('getMappedRange: the buffer is not mapped');
  const size = requestedSize ?? Math.max(0, state.size - offset);
  if (offset % MAP_OFFSET_ALIGNMENT !== 0) throw operationError('getMappedRange: offset must be a multiple of 8');
  if (size % SIZE_ALIGNMENT !== 0) throw operationError('getMappedRange: size must be a multiple of 4');
  if (offset < mapping.offset || offset + size > mapping.offset + mapping.size) {
    throw operationError('getMappedRange: the range is outside the mapped range');
  }
  for (const range of mapping.ranges) {
    const overlaps = offset < range.offset + range.size && offset + size > range.offset;
    if (overlaps) throw operationError('getMappedRange: the range overlaps one returned earlier');
  }
  const arrayBuffer = protectRange(state.device.ranges.take(size, mapping.atCreation));
  if (!mapping.atCreation && size > 0) {
    state.device.driver.readMapped(state.native, offset, new Uint8Array(arrayBuffer));
  }
  mapping.ranges.push({ offset, size, arrayBuffer });
  return arrayBuffer;
}

const isHostVisible = ({ usage }) => (usage & (MAP_READ | MAP_WRITE)) !== 0;

/** Write mapped bytes back. Buffers without a map usage are filled through the queue. */
function flushMapping(state, mapping) {
  const { driver } = state.device, isDirect = isHostVisible(state);
  for (const { offset, size, arrayBuffer } of mapping.ranges) {
    if (size === 0) continue;
    if (arrayBuffer.byteLength !== size) { // no host lets us refuse every way to transfer it
      state.device.report('validation', 'unmap: a mapped range was transferred away, so what was written to it is lost');
      continue;
    }
    const bytes = new Uint8Array(arrayBuffer);
    if (isDirect) driver.writeMapped(state.native, offset, bytes);
    else driver.writeBuffer(state.native, offset, bytes);
  }
  if (isDirect) driver.unmapBuffer(state.native);
}

/** End a mapping. Before destroy() nothing can read what was written, so its bytes are not kept. */
function unmap(state, keepsBytes = true) {
  const core = state.device;
  if (state.pendingMap !== null) {
    state.pendingMap.cancel('The buffer was unmapped before mapAsync finished');
    core.resourceEpoch++;
    return;
  }
  const { mapping } = state;
  if (mapping === null) return;
  state.mapping = null;
  state.mapState = MAP_STATE.UNMAPPED;
  core.mappedBuffers.delete(state.weakRef);
  core.resourceEpoch++;
  try {
    if (state.valid && !core.isLost) {
      if (mapping.mode === GPUMapMode.WRITE && keepsBytes) flushMapping(state, mapping);
      else if (isHostVisible(state)) core.driver.unmapBuffer(state.native);
    }
  } catch (error) {
    core.capture(error);
  }
  for (const { arrayBuffer } of mapping.ranges) if (arrayBuffer.byteLength > 0) core.ranges.retire(arrayBuffer);
}

/** Why a submission may not use this buffer, or null. */
function bufferSubmitProblem(state) {
  if (state.destroyed) return 'is destroyed';
  return state.mapState === MAP_STATE.UNMAPPED ? null : 'is mapped or being mapped';
}

/** Check that a buffer is usable with this device and has a usage. */
function requireBuffer(state, core, usage, usageName, path) {
  requireUsable(state, core, path);
  if ((state.usage & usage) === 0) failValidation(path, `the buffer needs the ${usageName} usage`);
}

export { GPUBuffer, bufferSubmitProblem, createBuffer, requireBuffer, unmapAll };
