// GPUComputePipeline and GPURenderPipeline, created synchronously or through promises.
import { createAutoLayout } from './gpu-auto-layout.js';
import { requireUsable } from './gpu-core.js';
import { GPUPipelineError, ValidationFailure, errorKind, failValidation } from './gpu-errors.js';
import { layoutState, sharedLayout, wrapLayout } from './gpu-layouts.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, requireState, stateOf } from './gpu-object.js';
import {
  convertRenderState, resolveDepthStencil, validateInterStage, validateMultisample, validatePrimitive,
  validateTargets, validateVertexBuffers,
} from './gpu-render-state.js';
import { convertStage, lateSizeChecks, resolveStage, validateStageLayout } from './gpu-shader.js';
import { TEXTURE_FORMATS, VERTEX_FORMATS } from './texture-formats.js';
import { requireArguments, required, toDictionary, toLabel, toU32 } from './webidl.js';

const MAX_U32 = 0xffffffff;

function bindGroupLayoutOf(state, index) {
  const core = state.device;
  let layout = layoutState(core, '', null, null);
  if (core.isLost) return wrapLayout(layout);
  try {
    if (!state.valid) failValidation('getBindGroupLayout', 'the pipeline is invalid');
    if (index >= core.limits.maxBindGroups) {
      failValidation(
        'getBindGroupLayout',
        `index ${index} must be below maxBindGroups (${core.limits.maxBindGroups})`
      );
    }
    const known = state.layout.groups[index];
    if (known) {
      layout = layoutState(core, '', known.shared, known.token);
    } else {
      const empty = sharedLayout(core, [], '');
      layout = layoutState(core, '', empty, state.layout.emptyToken ?? empty);
    }
  } catch (error) {
    core.capture(error);
  }
  return wrapLayout(layout);
}

class GPUComputePipeline extends GPUObjectBase {
  getBindGroupLayout(index) {
    requireArguments(arguments.length, 1, 'getBindGroupLayout');
    return bindGroupLayoutOf(stateOf(this, KIND.COMPUTE_PIPELINE), toU32(index, 'index'));
  }
}
defineInterface(GPUComputePipeline);

class GPURenderPipeline extends GPUObjectBase {
  getBindGroupLayout(index) {
    requireArguments(arguments.length, 1, 'getBindGroupLayout');
    return bindGroupLayoutOf(stateOf(this, KIND.RENDER_PIPELINE), toU32(index, 'index'));
  }
}
defineInterface(GPURenderPipeline);

// === Shared steps ===

function convertLayout(value) {
  // The union takes a pipeline layout or the string "auto".
  if (typeof value === 'object' && value !== null) {
    return requireState(value, KIND.PIPELINE_LAYOUT, 'descriptor.layout');
  }
  if (`${required(value, 'descriptor.layout')}` !== 'auto') {
    throw new TypeError('descriptor.layout: expected a GPUPipelineLayout or "auto"');
  }
  return null;
}

/** The explicit layout checked against every stage, or a new automatic one. */
function settleLayout(core, label, requested, stages, paths) {
  if (requested !== null) requireUsable(requested, core, 'descriptor.layout');
  const layout = requested ?? createAutoLayout(core, label, stages);
  stages.forEach((stage, i) => validateStageLayout(layout, stage, paths[i])); // an automatic one can also be wrong
  return layout;
}

/** Fields that draws and dispatches read. `requiredGroups` lists the groups that must be bound. */
function pipelineState(kind, core, label) {
  return {
    kind,
    label,
    device: core,
    valid: false,
    native: null,
    layout: null,
    requiredGroups: [],
    sizeChecks: [],
    immediateMask: 0,
    maxWorkgroups: Infinity,
  };
}

function adoptLayout(state, layout, stages) {
  state.layout = layout;
  state.requiredGroups = layout.groups.flatMap((group, index) =>
    group === null ? [] : [{ index, token: group.token }]
  );
  state.sizeChecks = lateSizeChecks(layout, stages);
  state.immediateMask = stages.reduce((mask, { reflection }) => (mask | reflection.immediateMask) >>> 0, 0);
}

// === Compute ===

/** How many workgroups a dispatch may have before a linear index that the shader reads no longer fits in a u32. */
function linearIndexLimit({ inputs, workgroupSize: [x, y, z] }) {
  const reads = name => inputs.some(({ builtin }) => builtin === name);
  if (reads('global_invocation_index')) return Math.floor(MAX_U32 / (x * y * z));
  return reads('workgroup_index') ? MAX_U32 : Infinity;
}

function prepareCompute(core, state, { label, layout, compute }) {
  const stage = resolveStage(core, 'compute', compute);
  const { workgroupSize: [x, y, z], workgroupMemorySize } = stage.reflection;
  const { limits } = core;
  const path = compute.path;
  if (
    x > limits.maxComputeWorkgroupSizeX ||
    y > limits.maxComputeWorkgroupSizeY ||
    z > limits.maxComputeWorkgroupSizeZ
  ) {
    failValidation(path, `workgroup size [${x}, ${y}, ${z}] exceeds the device limits`);
  }
  if (x * y * z > limits.maxComputeInvocationsPerWorkgroup) {
    failValidation(path, `${x * y * z} invocations exceed maxComputeInvocationsPerWorkgroup`);
  }
  if (workgroupMemorySize > limits.maxComputeWorkgroupStorageSize) {
    failValidation(
      path,
      `${workgroupMemorySize} bytes of workgroup memory exceed maxComputeWorkgroupStorageSize`
    );
  }
  adoptLayout(state, settleLayout(core, label, layout, [stage], [path]), [stage]);
  state.maxWorkgroups = linearIndexLimit(stage.reflection);
  return { label, layout: state.layout.native, compute: stage };
}

function convertComputeDescriptor(value) {
  const raw = toDictionary(value, 'descriptor');
  return {
    label: toLabel(raw),
    layout: convertLayout(raw.layout),
    compute: convertStage(required(raw.compute, 'descriptor.compute'), 'descriptor.compute'),
  };
}

// === Render ===

/** What draw validation needs from each vertex buffer slot. */
function vertexSlots(buffers) {
  return buffers.flatMap((buffer, slot) => {
    if (buffer === null) return [];
    const lastStride = buffer.attributes.reduce(
      (end, { offset, format }) => Math.max(end, offset + VERTEX_FORMATS[format].bytes),
      0
    );
    return [{ slot, stride: buffer.arrayStride, isInstance: buffer.stepMode === 'instance', lastStride }];
  });
}

/** One number per distinct set of attachment formats and sample count, so passes compare it in one step. */
function renderLayoutId(core, colorFormats, depthStencilFormat, sampleCount) {
  let count = colorFormats.length;
  while (count > 0 && colorFormats[count - 1] === null) count--;
  const key = `${colorFormats.slice(0, count).join()}|${depthStencilFormat ?? ''}|${sampleCount}`;
  core.renderLayouts ??= new Map();
  let id = core.renderLayouts.get(key);
  if (id === undefined) {
    id = core.renderLayouts.size + 1;
    core.renderLayouts.set(key, id);
  }
  return id;
}

function prepareRender(core, state, { label, layout, vertex, fragment, primitive, multisample, depthStencil }) {
  const vertexStage = resolveStage(core, 'vertex', vertex);
  const fragmentStage = fragment && resolveStage(core, 'fragment', fragment);
  const stages = fragmentStage ? [vertexStage, fragmentStage] : [vertexStage];
  const inputs = fragmentStage?.reflection.inputs ?? null;
  const outputs = fragmentStage?.reflection.outputs ?? [];
  const targets = fragment?.targets ?? [];
  validateVertexBuffers(core, vertex.buffers, vertexStage.reflection.inputs);
  validatePrimitive(core, primitive);
  validateTargets(core, targets, outputs);
  validateMultisample(core, multisample, fragmentStage && fragmentStage.reflection, targets);
  validateInterStage(core, vertexStage.reflection.outputs, inputs, primitive.topology);
  if (depthStencil === null && targets.every(target => target === null)) {
    failValidation('descriptor', 'needs a color target or depthStencil');
  }
  const depthState = depthStencil && resolveDepthStencil(core, depthStencil, primitive.topology);
  if (
    outputs.some(({ builtin }) => builtin === 'frag_depth') &&
    !(depthState && TEXTURE_FORMATS[depthState.format].hasDepth)
  ) {
    failValidation('descriptor.depthStencil', 'the shader writes frag_depth, so a depth format is needed');
  }
  adoptLayout(state, settleLayout(core, label, layout, stages, [vertex.path, fragment?.path]), stages);
  const slotCount = state.layout.groups.length + vertex.buffers.length;
  if (slotCount > core.limits.maxBindGroupsPlusVertexBuffers) {
    failValidation('descriptor', `${slotCount} bind groups and vertex buffers exceed maxBindGroupsPlusVertexBuffers`);
  }
  const info = depthState && TEXTURE_FORMATS[depthState.format];
  const writesStencil = ({ failOp, depthFailOp, passOp }) =>
    failOp !== 'keep' || depthFailOp !== 'keep' || passOp !== 'keep';
  Object.assign(state, {
    vertexSlots: vertexSlots(vertex.buffers),
    stripIndexFormat: primitive.stripIndexFormat,
    isStrip: primitive.topology.endsWith('strip'),
    layoutId: renderLayoutId(
      core,
      targets.map(target => target && target.format),
      depthState && depthState.format,
      multisample.count
    ),
    writesDepth: Boolean(info?.hasDepth && depthState.depthWriteEnabled),
    writesStencil: Boolean(
      info?.hasStencil &&
      depthState.stencilWriteMask !== 0 &&
      ((primitive.cullMode !== 'front' && writesStencil(depthState.stencilFront)) ||
        (primitive.cullMode !== 'back' && writesStencil(depthState.stencilBack)))
    ),
  });
  return {
    label, layout: state.layout.native, primitive, multisample, depthStencil: depthState,
    vertex: { stage: vertexStage, buffers: vertex.buffers },
    fragment: fragmentStage && { stage: fragmentStage, targets },
  };
}

function convertRenderDescriptor(core, value) {
  const raw = toDictionary(value, 'descriptor');
  return { label: toLabel(raw), layout: convertLayout(raw.layout), ...convertRenderState(core, raw) };
}

// === Creation ===

const FLAVORS = Object.freeze({
  compute: {
    kind: KIND.COMPUTE_PIPELINE,
    Class: GPUComputePipeline,
    prepare: prepareCompute,
    create: 'createComputePipeline',
    createAsync: 'createComputePipelineAsync',
    release: 'releaseComputePipeline',
  },
  render: {
    kind: KIND.RENDER_PIPELINE,
    Class: GPURenderPipeline,
    prepare: prepareRender,
    create: 'createRenderPipeline',
    createAsync: 'createRenderPipelineAsync',
    release: 'releaseRenderPipeline',
  },
});

function finishPipeline(core, flavor, state, native) {
  state.native = native;
  state.valid = true;
  core.releaseWhenUnused(state, flavor.release, native);
}

function createPipeline(core, flavor, descriptor) {
  const state = pipelineState(flavor.kind, core, descriptor.label);
  if (!core.isLost) {
    try {
      finishPipeline(core, flavor, state, core.driver[flavor.create](flavor.prepare(core, state, descriptor)));
    } catch (error) {
      core.capture(error);
    }
  }
  return new flavor.Class(CONSTRUCT, state);
}

function pipelineError(error) {
  // Only device-side failures become pipeline errors; anything else is a bug and keeps its own type.
  if (!(error instanceof ValidationFailure) && !`${error?.code}`.startsWith('DOE_JS_')) return error;
  return new GPUPipelineError(error.message, { reason: errorKind(error) === 'validation' ? 'validation' : 'internal' });
}

async function createPipelineAsync(core, flavor, descriptor) {
  const state = pipelineState(flavor.kind, core, descriptor.label);
  if (core.isLost) return new flavor.Class(CONSTRUCT, state);
  try {
    const prepared = flavor.prepare(core, state, descriptor);
    let native;
    if (core.driver[flavor.createAsync] !== undefined) {
      native = await core.driver[flavor.createAsync](prepared);
    } else {
      await new Promise(resolve => { setImmediate(resolve); });
      if (core.isLost) return new flavor.Class(CONSTRUCT, state);
      native = core.driver[flavor.create](prepared);
    }
    if (!core.isLost) finishPipeline(core, flavor, state, native);
  } catch (error) {
    await new Promise(resolve => { setImmediate(resolve); });
    // A lost device reports no errors, also when it was lost while the app waited.
    if (core.isLost) return new flavor.Class(CONSTRUCT, state);
    throw pipelineError(error);
  }
  return new flavor.Class(CONSTRUCT, state);
}

const createComputePipeline = (core, value) => createPipeline(core, FLAVORS.compute, convertComputeDescriptor(value));
const createRenderPipeline = (core, value) =>
  createPipeline(core, FLAVORS.render, convertRenderDescriptor(core, value));
const createComputePipelineAsync = async (core, value) =>
  createPipelineAsync(core, FLAVORS.compute, convertComputeDescriptor(value));
const createRenderPipelineAsync = async (core, value) =>
  createPipelineAsync(core, FLAVORS.render, convertRenderDescriptor(core, value));

export {
  GPUComputePipeline, GPURenderPipeline, createComputePipeline, createComputePipelineAsync, createRenderPipeline,
  createRenderPipelineAsync, renderLayoutId,
};
