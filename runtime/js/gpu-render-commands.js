// Drawing commands shared by render pass encoders and render bundle encoders.
import { COMMAND } from './driver-contract.js';
import { requireBuffer } from './gpu-buffer.js';
import { GPUBufferUsage } from './gpu-constants.js';
import { describe } from './gpu-core.js';
import { UNLIMITED } from './gpu-internal.js';
import { KIND, requireState, stateOf } from './gpu-object.js';
import { PassState, bindingProblem, setBindGroup, setImmediates } from './gpu-pass.js';
import { canRecord, insertDebugMarker, popDebugGroup, pushDebugGroup } from './gpu-recorder.js';
import { INDEX_FORMATS } from './gpu-render-state.js';
import { USAGE, UsageScope } from './gpu-usage.js';
import { requireArguments, toEnum, toI32, toU32, toU64 } from './webidl.js';

const INDEX_BYTES = Object.freeze({ uint16: 2, uint32: 4 });
const DRAW_INDIRECT_BYTES = 16;
const DRAW_INDEXED_INDIRECT_BYTES = 20;
const OFFSET_ALIGNMENT = 4;

class RenderState extends PassState {
  constructor(kind, core, recorder, label, { layoutId, depthReadOnly, stencilReadOnly }) {
    super(kind, core, recorder, label);
    this.layoutId = layoutId;
    this.depthReadOnly = depthReadOnly;
    this.stencilReadOnly = stencilReadOnly;
    this.scope = new UsageScope();
    this.boundGroups = new Set();
    this.fixedBuffers = new Set(); // vertex, index and indirect buffers
    this.vertexBuffers = new Array(core.limits.maxVertexBuffers).fill(null);
    this.indexBuffer = null; // { format, offset, size, count, buffer }
    this.vertexChecked = false;
    this.maxVertex = 0; // first vertex or instance number past the bound buffers
    this.maxInstance = 0;
    this.drawCount = 0;
    this.prologue = null; // render passes: compute work that must run before the pass
    this.indirects = null; // bundles: indirect draws to check each time the bundle runs
  }

  resetBindings() {
    super.resetBindings();
    this.vertexBuffers.fill(null);
    this.indexBuffer = null;
    this.vertexChecked = false;
  }
}

function useFixedBuffer(state, buffer) {
  if (state.fixedBuffers.has(buffer)) return;
  state.fixedBuffers.add(buffer);
  state.recorder.resources.buffers.add(buffer);
  state.scope.addBuffer(buffer, USAGE.READ);
}

function setPipeline(state, next) {
  const { recorder } = state;
  if (!canRecord(state, recorder, 'setPipeline') || next === state.pipeline) return;
  let problem = null;
  if (!next.valid) problem = 'is invalid';
  else if (next.device !== state.device) {
    problem = 'belongs to another device';
  } else if (next.layoutId !== state.layoutId) {
    problem = 'has other attachment formats or another sample count than the pass';
  } else if (state.depthReadOnly && next.writesDepth) problem = 'writes depth, but depth is read-only here';
  else if (state.stencilReadOnly && next.writesStencil)
    problem = 'writes stencil, but stencil is read-only here';
  if (problem !== null) {
    recorder.fail(`setPipeline: ${describe(next, 'the pipeline')} ${problem}`);
    return;
  }
  state.pipeline = next;
  state.bindingsChecked = false;
  state.vertexChecked = false;
  recorder.resources.references.push(next);
  state.commands.push(COMMAND.SET_RENDER_PIPELINE, next.native);
}

function setVertexBuffer(state, slot, buffer, offset, requestedSize) {
  const { recorder, vertexBuffers } = state;
  if (!canRecord(state, recorder, 'setVertexBuffer')) return;
  const available = buffer === null ? 0 : buffer.size;
  const size = requestedSize ?? Math.max(0, available - offset);
  if (slot >= vertexBuffers.length) {
    recorder.fail(`setVertexBuffer: slot ${slot} must be below maxVertexBuffers (${vertexBuffers.length})`);
  } else if (offset % OFFSET_ALIGNMENT !== 0)
    recorder.fail('setVertexBuffer: the offset must be a multiple of 4');
  else if (offset + size > available) recorder.fail('setVertexBuffer: the range is outside the buffer');
  else if (buffer === null) {
    vertexBuffers[slot] = null;
    state.vertexChecked = false;
    state.commands.push(COMMAND.SET_VERTEX_BUFFER, slot, null, 0, 0);
  } else {
    requireBuffer(buffer, state.device, GPUBufferUsage.VERTEX, 'VERTEX', 'setVertexBuffer');
    const bound = vertexBuffers[slot];
    if (bound !== null && bound.buffer === buffer && bound.offset === offset && bound.size === size) return;
    vertexBuffers[slot] = { buffer, offset, size };
    state.vertexChecked = false;
    useFixedBuffer(state, buffer);
    state.commands.push(COMMAND.SET_VERTEX_BUFFER, slot, buffer.native, offset, size);
  }
}

function setIndexBuffer(state, buffer, format, offset, requestedSize) {
  const { recorder } = state;
  if (!canRecord(state, recorder, 'setIndexBuffer')) return;
  requireBuffer(buffer, state.device, GPUBufferUsage.INDEX, 'INDEX', 'setIndexBuffer');
  const bytes = INDEX_BYTES[format];
  const size = requestedSize ?? Math.max(0, buffer.size - offset);
  if (offset % bytes !== 0) recorder.fail(`setIndexBuffer: the offset must be a multiple of ${bytes}`);
  else if (offset + size > buffer.size) recorder.fail('setIndexBuffer: the range is outside the buffer');
  else {
    state.indexBuffer = { format, count: Math.floor(size / bytes) };
    useFixedBuffer(state, buffer);
    state.commands.push(COMMAND.SET_INDEX_BUFFER, buffer.native, format, offset, size);
  }
}

// === Draw checks ===

/** Work out how many vertices and instances the bound vertex buffers hold, or say which one is missing. */
function checkVertexBuffers(state) {
  let maxVertex = Infinity;
  let maxInstance = Infinity;
  for (const { slot, stride, isInstance, lastStride } of state.pipeline.vertexSlots) {
    const bound = state.vertexBuffers[slot];
    if (bound === null) return `vertex buffer ${slot} is not set`;
    let count = 0;
    if (bound.size >= lastStride) count = stride === 0 ? Infinity : Math.floor((bound.size - lastStride) / stride) + 1;
    if (isInstance) maxInstance = Math.min(maxInstance, count);
    else maxVertex = Math.min(maxVertex, count);
  }
  state.maxVertex = maxVertex;
  state.maxInstance = maxInstance;
  state.vertexChecked = true;
  return null;
}

/** Common checks of every draw. True when the draw can be recorded. */
function checkDraw(state, name, isIndexed) {
  const { recorder } = state;
  if (!canRecord(state, recorder, name)) return false;
  let problem = state.bindingsChecked ? null : bindingProblem(state);
  if (problem === null) {
    state.bindingsChecked = true;
    if (!state.vertexChecked) problem = checkVertexBuffers(state);
  }
  if (problem === null && isIndexed) {
    const { indexBuffer, pipeline } = state;
    if (indexBuffer === null) {
      problem = 'no index buffer is set';
    } else if (pipeline.isStrip && pipeline.stripIndexFormat !== indexBuffer.format) {
      problem = `the pipeline's stripIndexFormat is not ${indexBuffer.format}`;
    }
  }
  if (problem !== null) {
    recorder.fail(`${name}: ${problem}`);
    return false;
  }
  state.drawCount++;
  return true;
}

function drawIndirect(state, buffer, offset, isIndexed) {
  const name = isIndexed ? 'drawIndexedIndirect' : 'drawIndirect';
  const { recorder, commands, device: core } = state;
  if (!checkDraw(state, name, isIndexed)) return;
  requireBuffer(buffer, core, GPUBufferUsage.INDIRECT, 'INDIRECT', name);
  if (offset % OFFSET_ALIGNMENT !== 0) {
    recorder.fail(`${name}: the offset must be a multiple of 4`);
  } else if (offset + (isIndexed ? DRAW_INDEXED_INDIRECT_BYTES : DRAW_INDIRECT_BYTES) > buffer.size) {
    recorder.fail(`${name}: the arguments reach past the buffer`);
  } else {
    useFixedBuffer(state, buffer);
    const opcode = isIndexed ? COMMAND.DRAW_INDEXED_INDIRECT : COMMAND.DRAW_INDIRECT;
    if (core.driver.traits.checksIndirectDraw || buffer.destroyed) {
      commands.push(opcode, buffer.native, offset);
      return;
    }
    const draw = {
      position: commands.length,
      buffer,
      offset,
      isIndexed,
      limit: Math.min(isIndexed ? state.indexBuffer.count : state.maxVertex, UNLIMITED),
      instances: Math.min(state.maxInstance, UNLIMITED),
    };
    if (state.kind === KIND.BUNDLE_ENCODER) {
      (state.indirects ??= []).push(draw);
      commands.push(opcode, buffer.native, offset);
    } else {
      const checked = checkIndirectDraw(state, draw);
      commands.push(opcode, checked.buffer, checked.offset);
    }
  }
}

/** Queue a check of the draw's arguments before the pass. Returns where the checked copy will be. */
function checkIndirectDraw(state, draw) {
  state.prologue ??= state.device.internal.beginChecks(state.recorder);
  return state.device.internal.checkDraw(state.prologue, draw);
}

/** Add the shared command methods to a class whose objects have the state kind `kind`. */
function addRenderCommands(Class, kind) {
  const passOf = pass => stateOf(pass, kind);
  const optionalSize = size => (size === undefined ? undefined : toU64(size, 'size'));
  // requireBuffer throws; keep the failure with the encoder.
  const guarded = (state, action, ...args) => {
    try {
      action(state, ...args);
    } catch (error) {
      state.recorder.capture(error);
    }
  };
  const methods = {
    setPipeline(pipeline) {
      const state = passOf(this);
      requireArguments(arguments.length, 1, 'setPipeline');
      setPipeline(state, requireState(pipeline, KIND.RENDER_PIPELINE, 'pipeline'));
    },
    setBindGroup(index, bindGroup, dynamicOffsets, start, length) {
      setBindGroup(passOf(this), arguments.length, index, bindGroup, dynamicOffsets, start, length);
    },
    setImmediates(rangeOffset, data, dataOffset, size) {
      setImmediates(passOf(this), arguments.length, rangeOffset, data, dataOffset, size);
    },
    setVertexBuffer(slot, buffer, offset, size) {
      const state = passOf(this);
      requireArguments(arguments.length, 2, 'setVertexBuffer');
      guarded(
        state,
        setVertexBuffer,
        toU32(slot, 'slot'),
        buffer === null || buffer === undefined ? null : requireState(buffer, KIND.BUFFER, 'buffer'),
        offset === undefined ? 0 : toU64(offset, 'offset'),
        optionalSize(size)
      );
    },
    setIndexBuffer(buffer, format, offset, size) {
      const state = passOf(this);
      requireArguments(arguments.length, 2, 'setIndexBuffer');
      guarded(
        state,
        setIndexBuffer,
        requireState(buffer, KIND.BUFFER, 'buffer'),
        toEnum(format, INDEX_FORMATS, 'indexFormat'),
        offset === undefined ? 0 : toU64(offset, 'offset'),
        optionalSize(size)
      );
    },
    draw(vertexCount, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
      const state = passOf(this);
      requireArguments(arguments.length, 1, 'draw');
      const vertices = toU32(vertexCount, 'vertexCount');
      const instances = toU32(instanceCount, 'instanceCount');
      const vertex = toU32(firstVertex, 'firstVertex');
      const instance = toU32(firstInstance, 'firstInstance');
      if (!checkDraw(state, 'draw', false)) return;
      if (vertex + vertices > state.maxVertex) {
        state.recorder.fail(
          `draw: the vertex buffers hold ${state.maxVertex} vertices, the draw reads ${vertex + vertices}`
        );
      } else if (instance + instances > state.maxInstance) {
        state.recorder.fail(
          `draw: the vertex buffers hold ${state.maxInstance} instances, the draw reads ${instance + instances}`
        );
      } else if (vertices !== 0 && instances !== 0) {
        state.commands.push(COMMAND.DRAW, vertices, instances, vertex, instance);
      }
    },
    drawIndexed(indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
      const state = passOf(this);
      requireArguments(arguments.length, 1, 'drawIndexed');
      const indices = toU32(indexCount, 'indexCount');
      const instances = toU32(instanceCount, 'instanceCount');
      const first = toU32(firstIndex, 'firstIndex');
      const base = toI32(baseVertex, 'baseVertex');
      const instance = toU32(firstInstance, 'firstInstance');
      if (!checkDraw(state, 'drawIndexed', true)) return;
      if (first + indices > state.indexBuffer.count) {
        state.recorder.fail(
          `drawIndexed: the index buffer holds ${state.indexBuffer.count} indices, the draw reads ${first + indices}`
        );
      } else if (instance + instances > state.maxInstance) {
        state.recorder.fail(
          `drawIndexed: the vertex buffers hold ${state.maxInstance} instances, the draw reads ${instance + instances}`
        );
      } else if (indices !== 0 && instances !== 0) {
        state.commands.push(COMMAND.DRAW_INDEXED, indices, instances, first, base, instance);
      }
    },
    drawIndirect(indirectBuffer, indirectOffset) {
      const state = passOf(this);
      requireArguments(arguments.length, 2, 'drawIndirect');
      guarded(
        state,
        drawIndirect,
        requireState(indirectBuffer, KIND.BUFFER, 'indirectBuffer'),
        toU64(indirectOffset, 'indirectOffset'),
        false
      );
    },
    drawIndexedIndirect(indirectBuffer, indirectOffset) {
      const state = passOf(this);
      requireArguments(arguments.length, 2, 'drawIndexedIndirect');
      guarded(
        state,
        drawIndirect,
        requireState(indirectBuffer, KIND.BUFFER, 'indirectBuffer'),
        toU64(indirectOffset, 'indirectOffset'),
        true
      );
    },
    pushDebugGroup() { const state = passOf(this); pushDebugGroup(state, state.recorder, arguments); },
    popDebugGroup() { const state = passOf(this); popDebugGroup(state, state.recorder); },
    insertDebugMarker() { const state = passOf(this); insertDebugMarker(state, state.recorder, arguments); },
  };
  Object.defineProperties(Class.prototype, Object.getOwnPropertyDescriptors(methods));
}

export { RenderState, addRenderCommands, checkIndirectDraw };
