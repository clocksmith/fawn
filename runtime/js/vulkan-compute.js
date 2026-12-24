// Shader modules, compute pipelines and compute pass recording.
import { ACCESS, BIND_POINT, RESULT, STAGE } from './vulkan-constants.js';
import { VulkanPassState } from './vulkan-pass-state.js';
import { OP } from './vulkan-stream.js';
import { generateSPIRV } from './wgsl-spirv.js';

const encoder = new TextEncoder();
const encodedNames = new Map(); // the generator uses one name, so encoding it for every pipeline is waste

/** Compile one stage. The module can be destroyed as soon as the pipeline exists. */
function createShader(objects, stage) {
  const { spirv, entryPoint } = generateSPIRV(stage.module, stage);
  const slot = objects.take();
  const result = objects.native.shader(slot, spirv, spirv.length);
  if (result === RESULT.SUCCESS) return { slot, entryPoint };
  objects.giveBack(slot);
  throw objects.failure(result);
}

/** Entry point names as one block of zero-terminated strings. */
function entryPointNames(shaders) {
  const names = shaders.map(({ entryPoint }) => `${entryPoint}\0`).join('');
  let bytes = encodedNames.get(names);
  if (bytes === undefined) {
    bytes = encoder.encode(names);
    encodedNames.set(names, bytes);
  }
  return bytes;
}

function createComputePipeline(objects, { layout, compute }) {
  const shader = createShader(objects, compute);
  const slot = objects.take();
  const words = Uint32Array.of(layout.slot, shader.slot);
  const names = entryPointNames([shader]);
  const result = objects.native.compute_pipeline(slot, words, words.length, names, names.length);
  objects.destroy(shader.slot);
  if (result === RESULT.SUCCESS) return { slot, layout };
  objects.giveBack(slot);
  throw objects.failure(result);
}

class VulkanComputeRecorder {
  constructor(driver) {
    this.driver = driver;
    this.queue = driver.queue;
    this.state = new VulkanPassState(this.queue.stream, BIND_POINT.COMPUTE);
  }

  begin() { this.state.clear(); }

  /** Settle conflicts with earlier work, then bind. `indirect` is the argument buffer or null. */
  prepare(indirect) {
    const { driver, state, queue: { tracker, serial } } = this;
    const { groups, pipeline: { layout: { groupCount } } } = state;
    let hasConflict = indirect !== null && tracker.conflicts(indirect, false);
    for (let i = 0; i < groupCount; i++) {
      const group = groups[i];
      if (!group) continue;
      driver.prepareGroup(group);
      hasConflict ||= groupConflicts(tracker, group);
    }
    if (hasConflict) tracker.barrier();
    for (let i = 0; i < groupCount; i++) if (groups[i]) markGroup(tracker, groups[i], STAGE.COMPUTE, serial);
    if (indirect) {
      tracker.mark(indirect, STAGE.INDIRECT, 0);
      indirect.use = serial;
    }
    state.bind();
  }

  dispatch(x, y, z) {
    this.prepare(null);
    this.queue.stream.three(OP.DISPATCH, x, y, z);
  }

  dispatchIndirect(buffer, offset) {
    this.driver.prepareBuffer(buffer);
    this.prepare(buffer);
    this.queue.stream.at(OP.DISPATCH_INDIRECT, buffer.slot, offset);
  }
}

function groupConflicts(tracker, { reads, writes }) {
  for (let i = 0; i < writes.length; i++) if (tracker.conflicts(writes[i], true)) return true;
  for (let i = 0; i < reads.length; i++) if (tracker.conflicts(reads[i], false)) return true;
  return false;
}

function markGroup(tracker, { reads, writes }, stages, serial) {
  for (let i = 0; i < reads.length; i++) {
    tracker.mark(reads[i], stages, 0);
    reads[i].use = serial;
  }
  for (let i = 0; i < writes.length; i++) {
    tracker.mark(writes[i], stages, ACCESS.SHADER_WRITE);
    writes[i].use = serial;
  }
}

export { VulkanComputeRecorder, createComputePipeline, createShader, entryPointNames, groupConflicts, markGroup };
