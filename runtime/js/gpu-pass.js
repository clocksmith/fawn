// State and commands that every pass and bundle encoder shares: bind groups, immediates, debug groups, and the
// checks made at each draw or dispatch. Checks are repeated only after state they depend on has changed.
import { COMMAND } from './driver-contract.js';
import { describe } from './gpu-core.js';
import { operationError } from './gpu-errors.js';
import { STATUS, canRecord } from './gpu-recorder.js';
import { KIND, requireState } from './gpu-object.js';
import { UsageScope, aliasesWritable } from './gpu-usage.js';
import { requireArguments, toSequence, toU32, toU64 } from './webidl.js';

const NO_OFFSETS = Object.freeze([]);
const BYTES_PER_WORD = 4;
const LIST_OVERLOAD_ARGUMENTS = 3;
const ARRAY_OVERLOAD_ARGUMENTS = 5;

class PassState {
  /** `recorder` receives the commands. A bundle encoder passes its own. */
  constructor(kind, core, recorder, label) {
    this.kind = kind;
    this.device = core;
    this.recorder = recorder;
    this.commands = recorder.commands;
    this.label = label;
    this.status = STATUS.OPEN;
    this.debugDepth = 0;
    this.pipeline = null;
    this.groups = new Array(core.limits.maxBindGroups).fill(null);
    this.offsets = new Array(core.limits.maxBindGroups).fill(NO_OFFSETS);
    this.bindingsChecked = false;
    this.immediateMask = 0; // one bit per 4-byte word that has been set
    this.scope = null; // render passes and bundles: one usage scope for the whole pass
    this.boundGroups = null; // render passes and bundles: driver handles for the pass descriptor
  }

  /** Forget everything bound, as after executeBundles. */
  resetBindings() {
    this.pipeline = null;
    this.groups.fill(null);
    this.offsets.fill(NO_OFFSETS);
    this.bindingsChecked = false;
    this.immediateMask = 0;
  }
}

// === Bind groups ===

/** Dynamic offsets as an array of u32, from either overload of setBindGroup. */
function convertOffsets(argumentCount, offsets, start, length) {
  if (argumentCount <= LIST_OVERLOAD_ARGUMENTS) {
    return offsets === undefined ? NO_OFFSETS : toSequence(offsets, 'dynamicOffsets', toU32);
  }
  if (argumentCount < ARRAY_OVERLOAD_ARGUMENTS || !(offsets instanceof Uint32Array)) {
    throw new TypeError(
      'setBindGroup: expected (index, bindGroup, dynamicOffsets) or (index, bindGroup, Uint32Array, start, length)'
    );
  }
  const first = toU64(start, 'dynamicOffsetsDataStart');
  const count = toU32(length, 'dynamicOffsetsDataLength');
  if (first + count > offsets.length) {
    throw new RangeError('setBindGroup: the dynamic offset range is outside the array');
  }
  return Array.from(offsets.subarray(first, first + count));
}

function dynamicOffsetProblem(state, group, offsets) {
  const { dynamic, entries } = group.layout.shared;
  if (offsets.length !== dynamic.length) return `expected ${dynamic.length} dynamic offsets, got ${offsets.length}`;
  if (offsets.length === 0) return null;
  const { minUniformBufferOffsetAlignment, minStorageBufferOffsetAlignment } = state.device.limits;
  for (const { buffer, offset, size, dynamicIndex } of group.buffers) {
    if (dynamicIndex < 0) continue;
    const value = offsets[dynamicIndex];
    const isUniform = entries[dynamic[dynamicIndex]].type === 'uniform';
    if (value % (isUniform ? minUniformBufferOffsetAlignment : minStorageBufferOffsetAlignment) !== 0) {
      return `dynamic offset ${value} is misaligned`;
    }
    if (offset + value + size > buffer.size) {
      return `dynamic offset ${value} moves the binding past the end of its buffer`;
    }
  }
  return null;
}

/** Note a bind group's resources for submit, and for the pass when it is one usage scope. */
function useBindGroup(state, group) {
  const { recorder } = state;
  if (group.lastRecorder !== recorder) {
    group.lastRecorder = recorder;
    recorder.resources.bindGroups.add(group);
  }
  if (state.scope !== null && !state.boundGroups.has(group)) {
    state.boundGroups.add(group);
    state.scope.addBindGroup(group);
  }
}

function setBindGroup(state, argumentCount, rawIndex, rawGroup, rawOffsets, start, length) {
  requireArguments(argumentCount, 2, 'setBindGroup');
  const index = toU32(rawIndex, 'index');
  const group =
    rawGroup === null || rawGroup === undefined ? null : requireState(rawGroup, KIND.BIND_GROUP, 'bindGroup');
  const offsets = argumentCount === 2 ? NO_OFFSETS : convertOffsets(argumentCount, rawOffsets, start, length);
  const { recorder, groups } = state;
  if (!canRecord(state, recorder, 'setBindGroup')) return;
  if (index >= groups.length) {
    recorder.fail(`setBindGroup: index ${index} must be below maxBindGroups (${groups.length})`);
    return;
  }
  if (group === null) {
    if (offsets.length !== 0) recorder.fail('setBindGroup: a null bind group takes no dynamic offsets');
    else if (groups[index] !== null) {
      groups[index] = null;
      state.bindingsChecked = false;
      state.commands.push(COMMAND.SET_BIND_GROUP, index, null, 0);
    }
    return;
  }
  if (group === groups[index] && offsets.length === 0 && state.offsets[index].length === 0) return;
  if (!group.valid || group.device !== state.device) {
    recorder.fail(
      `setBindGroup: ${describe(group, 'the bind group')} ${group.valid ? 'belongs to another device' : 'is invalid'}`
    );
    return;
  }
  if (offsets.length !== 0 || group.layout.shared.dynamic.length !== 0) {
    const problem = dynamicOffsetProblem(state, group, offsets);
    if (problem !== null) {
      recorder.fail(`setBindGroup: ${problem}`);
      return;
    }
  }
  groups[index] = group;
  state.offsets[index] = offsets;
  state.bindingsChecked = false;
  useBindGroup(state, group);
  emitBindGroup(state.commands, index, group, offsets);
}

function emitBindGroup(commands, index, group, offsets) {
  commands.push(COMMAND.SET_BIND_GROUP, index, group.native, offsets.length);
  for (let i = 0; i < offsets.length; i++) commands.push(offsets[i]);
}

// === Immediates ===

const wordMask = (offset, bytes) => {
  const words = bytes / BYTES_PER_WORD;
  // A shift by 32 would be a shift by zero.
  const bits = words >= 32 ? 0xffffffff : (1 << words) - 1;
  return (bits << (offset / BYTES_PER_WORD)) >>> 0;
};

function setImmediates(state, argumentCount, rawOffset, data, rawDataOffset, rawSize) {
  requireArguments(argumentCount, 2, 'setImmediates');
  const offset = toU32(rawOffset, 'rangeOffset');
  const isView = ArrayBuffer.isView(data);
  if (!isView && !(data instanceof ArrayBuffer) && !(data instanceof SharedArrayBuffer)) {
    throw new TypeError('data: expected an ArrayBuffer or a view of one');
  }
  const unit = isView && !(data instanceof DataView) ? data.BYTES_PER_ELEMENT : 1;
  const dataOffset = rawDataOffset === undefined ? 0 : toU64(rawDataOffset, 'dataOffset');
  const start = dataOffset * unit;
  const size = rawSize === undefined ? data.byteLength - start : toU64(rawSize, 'size') * unit;
  if (size < 0 || start + size > data.byteLength) {
    throw operationError('setImmediates: the source range is outside the data');
  }
  if (size % BYTES_PER_WORD !== 0) throw operationError('setImmediates: the size must be a multiple of 4');
  const { recorder } = state;
  if (!canRecord(state, recorder, 'setImmediates')) return;
  const { maxImmediateSize } = state.device.limits;
  if (offset % BYTES_PER_WORD !== 0) {
    recorder.fail('setImmediates: rangeOffset must be a multiple of 4');
  } else if (offset + size > maxImmediateSize) {
    recorder.fail(`setImmediates: the range ends past maxImmediateSize (${maxImmediateSize})`);
  } else if (size > 0) {
    // The app may change its data before submit, and the bytes may be unaligned.
    const bytes = new Uint8Array(size);
    bytes.set(
      isView ? new Uint8Array(data.buffer, data.byteOffset + start, size) : new Uint8Array(data, start, size)
    );
    if ((state.immediateMask | wordMask(offset, size)) >>> 0 !== state.immediateMask)
      state.bindingsChecked = false;
    state.immediateMask = (state.immediateMask | wordMask(offset, size)) >>> 0;
    state.commands.push(COMMAND.SET_IMMEDIATES, offset, new Uint32Array(bytes.buffer));
  }
}

// === Draw and dispatch checks ===

/** What stops the pipeline from using the bound groups, or null. */
function bindingProblem(state) {
  const { pipeline, groups } = state;
  if (pipeline === null) return 'no pipeline is set';
  const { requiredGroups, sizeChecks } = pipeline;
  let hasWritable = false;
  for (let i = 0; i < requiredGroups.length; i++) {
    const { index, token } = requiredGroups[i];
    const group = groups[index];
    if (group === null) return `bind group ${index} is not set`;
    if (group.token !== token) return `bind group ${index} was made for a different layout than the pipeline's`;
    hasWritable ||= group.hasWritable;
  }
  for (let i = 0; i < sizeChecks.length; i++) {
    const { group, entry, bytes } = sizeChecks[i];
    if (groups[group].sizes[entry] < bytes) {
      const { binding } = groups[group].layout.shared.entries[entry];
      return `binding ${binding} of group ${group} is smaller than the ${bytes} bytes the shader needs`;
    }
  }
  if ((pipeline.immediateMask & ~state.immediateMask) !== 0) return 'the shader uses immediates that have not been set';
  return hasWritable && hasAliases(state) ? 'two bindings overlap and one of them is writable' : null;
}

function hasAliases({ pipeline: { requiredGroups }, groups, offsets }) {
  if (requiredGroups.length === 1) {
    const { index } = requiredGroups[0];
    const group = groups[index];
    if (!group.needsOwnScopeCheck || offsets[index].length === 0) return group.aliases;
  }
  return aliasesWritable(
    requiredGroups.map(({ index }) => groups[index]),
    requiredGroups.map(({ index }) => offsets[index])
  );
}

const dispatchScope = new UsageScope();

/** Conflict inside one dispatch, which is a usage scope of its own. */
function dispatchConflict({ pipeline: { requiredGroups }, groups }, indirect) {
  // Other groups and indirect arguments can introduce a use that the group alone did not have.
  if (indirect === null && requiredGroups.length === 1 && !groups[requiredGroups[0].index].needsOwnScopeCheck) return null;
  let hasWritable = false;
  for (let i = 0; i < requiredGroups.length; i++) hasWritable ||= groups[requiredGroups[i].index].hasWritable;
  if (!hasWritable) return null;
  dispatchScope.clear();
  for (const { index } of requiredGroups) dispatchScope.addBindGroup(groups[index]);
  if (indirect !== null) dispatchScope.addIndirect(indirect);
  const { conflict } = dispatchScope;
  dispatchScope.clear();
  return conflict;
}

export { PassState, bindingProblem, dispatchConflict, emitBindGroup, setBindGroup, setImmediates };
