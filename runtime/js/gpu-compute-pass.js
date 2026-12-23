// GPUComputePassEncoder.
import { COMMAND } from './driver-contract.js';
import { GPUBufferUsage, GPUShaderStage } from './gpu-constants.js';
import { requireBuffer } from './gpu-buffer.js';
import { describe } from './gpu-core.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, requireState, stateOf } from './gpu-object.js';
import { bindingProblem, dispatchConflict, emitBindGroup, setBindGroup, setImmediates } from './gpu-pass.js';
import { convertTimestampWrites, validateTimestampWrites } from './gpu-query.js';
import { STATUS, canRecord, insertDebugMarker, popDebugGroup, pushDebugGroup } from './gpu-recorder.js';
import { requireArguments, toDictionary, toLabel, toU32, toU64 } from './webidl.js';

const DISPATCH_INDIRECT_BYTES = 12;
const INDIRECT_ALIGNMENT = 4;

const passOf = pass => stateOf(pass, KIND.COMPUTE_PASS);

class GPUComputePassEncoder extends GPUObjectBase {
  setPipeline(pipeline) {
    const state = passOf(this);
    requireArguments(arguments.length, 1, 'setPipeline');
    const next = requireState(pipeline, KIND.COMPUTE_PIPELINE, 'pipeline');
    const { recorder } = state;
    if (!canRecord(state, recorder, 'setPipeline') || next === state.pipeline) return;
    if (!next.valid || next.device !== state.device) {
      recorder.fail(`setPipeline: ${describe(next, 'the pipeline')} ${next.valid ? 'belongs to another device' : 'is invalid'}`);
      return;
    }
    state.pipeline = next;
    state.bindingsChecked = false;
    recorder.resources.references.push(next);
    state.commands.push(COMMAND.SET_COMPUTE_PIPELINE, next.native);
  }

  setBindGroup(index, bindGroup, dynamicOffsets, start, length) {
    setBindGroup(passOf(this), arguments.length, index, bindGroup, dynamicOffsets, start, length);
  }

  setImmediates(rangeOffset, data, dataOffset, size) { setImmediates(passOf(this), arguments.length, rangeOffset, data, dataOffset, size); }

  dispatchWorkgroups(workgroupCountX, workgroupCountY = 1, workgroupCountZ = 1) {
    const state = passOf(this);
    requireArguments(arguments.length, 1, 'dispatchWorkgroups');
    const x = toU32(workgroupCountX, 'workgroupCountX');
    const y = toU32(workgroupCountY, 'workgroupCountY');
    const z = toU32(workgroupCountZ, 'workgroupCountZ');
    if (!canRecord(state, state.recorder, 'dispatchWorkgroups') || !checkBindings(state, 'dispatchWorkgroups')) return;
    const max = state.device.limits.maxComputeWorkgroupsPerDimension;
    if (x > max || y > max || z > max) {
      state.recorder.fail(`dispatchWorkgroups: [${x}, ${y}, ${z}] exceeds maxComputeWorkgroupsPerDimension (${max})`);
      return;
    }
    if (x !== 0 && y !== 0 && z !== 0) state.commands.push(COMMAND.DISPATCH, x, y, z);
  }

  dispatchWorkgroupsIndirect(indirectBuffer, indirectOffset) {
    const state = passOf(this);
    requireArguments(arguments.length, 2, 'dispatchWorkgroupsIndirect');
    const buffer = requireState(indirectBuffer, KIND.BUFFER, 'indirectBuffer');
    const offset = toU64(indirectOffset, 'indirectOffset');
    if (canRecord(state, state.recorder, 'dispatchWorkgroupsIndirect') && checkBindings(state, 'dispatchWorkgroupsIndirect')) dispatchIndirect(state, buffer, offset);
  }

  pushDebugGroup() { const state = passOf(this); pushDebugGroup(state, state.recorder, arguments); }
  popDebugGroup() { const state = passOf(this); popDebugGroup(state, state.recorder); }
  insertDebugMarker() { const state = passOf(this); insertDebugMarker(state, state.recorder, arguments); }

  end() {
    const state = passOf(this);
    if (!endPass(state, 'end')) return;
    state.commands.push(COMMAND.END_COMPUTE_PASS);
  }
}
defineInterface(GPUComputePassEncoder);

/** Close a pass and unlock its encoder. False when the pass cannot be ended. */
function endPass(state, name) {
  const { recorder } = state;
  // The encoder is no longer locked when it was finished with this pass still open.
  if (state.status !== STATUS.OPEN || recorder.status !== STATUS.LOCKED) {
    state.status = STATUS.ENDED;
    state.device.report('validation', `${name}: the pass has already ended or never began`);
    return false;
  }
  state.status = STATUS.ENDED;
  recorder.status = STATUS.OPEN;
  if (state.debugDepth !== 0) recorder.fail(`${name}: ${state.debugDepth} debug groups are still open`);
  return true;
}

function checkBindings(state, name) {
  if (state.bindingsChecked) return true;
  const problem = bindingProblem(state) ?? dispatchConflict(state, GPUShaderStage.COMPUTE, null);
  if (problem !== null) {
    state.recorder.fail(`${name}: ${problem}`);
    return false;
  }
  state.bindingsChecked = true;
  return true;
}

function dispatchIndirect(state, buffer, offset) {
  const { recorder, commands, device: core } = state;
  try {
    requireBuffer(buffer, core, GPUBufferUsage.INDIRECT, 'INDIRECT', 'dispatchWorkgroupsIndirect');
  } catch (error) {
    recorder.capture(error);
    return;
  }
  if (offset % INDIRECT_ALIGNMENT !== 0) recorder.fail('dispatchWorkgroupsIndirect: the offset must be a multiple of 4');
  else if (offset + DISPATCH_INDIRECT_BYTES > buffer.size) recorder.fail('dispatchWorkgroupsIndirect: the arguments reach past the buffer');
  else {
    const conflict = dispatchConflict(state, GPUShaderStage.COMPUTE, buffer);
    if (conflict !== null) {
      recorder.fail(`dispatchWorkgroupsIndirect: ${conflict}`);
      return;
    }
    recorder.resources.buffers.add(buffer);
    if (core.driver.traits.checksIndirectDispatch || buffer.destroyed) {
      commands.push(COMMAND.DISPATCH_INDIRECT, buffer.native, offset);
      return;
    }
    const checked = core.internal.checkDispatch(commands, buffer, offset);
    restoreState(state, core.internal.groupCount);
    commands.push(COMMAND.DISPATCH_INDIRECT, checked.buffer, checked.offset);
  }
}

/** Put back what an internal dispatch in this pass replaced: pipeline, first bind groups and immediates. */
function restoreState({ commands, pipeline, groups, offsets, immediates }, groupCount) {
  commands.push(COMMAND.SET_COMPUTE_PIPELINE, pipeline.native);
  for (let i = 0; i < groupCount; i++) {
    if (groups[i] === null) commands.push(COMMAND.SET_BIND_GROUP, i, null, 0);
    else emitBindGroup(commands, i, groups[i], offsets[i]);
  }
  if (immediates !== null) commands.push(COMMAND.SET_IMMEDIATES, 0, immediates.slice());
}

function convertComputePassDescriptor(value) {
  const raw = toDictionary(value, 'descriptor');
  return { label: toLabel(raw), timestampWrites: convertTimestampWrites(raw.timestampWrites, 'descriptor.timestampWrites') };
}

/** The driver's form of timestampWrites, after validation. Notes the query set for submit. */
function useTimestampWrites(core, recorder, writes) {
  if (writes === null) return null;
  validateTimestampWrites(core, writes, 'descriptor.timestampWrites');
  recorder.resources.querySets.add(writes.querySet);
  return { ...writes, querySet: writes.querySet.native };
}

function beginComputePass(state, { label, timestampWrites }) {
  state.commands.push(COMMAND.BEGIN_COMPUTE_PASS, { label, timestampWrites: useTimestampWrites(state.device, state.recorder, timestampWrites) });
}

const wrapComputePass = state => new GPUComputePassEncoder(CONSTRUCT, state);

export { GPUComputePassEncoder, beginComputePass, convertComputePassDescriptor, endPass, useTimestampWrites, wrapComputePass };
