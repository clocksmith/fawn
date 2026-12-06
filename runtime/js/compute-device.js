import { convertPipelineStage } from './pipeline-stage.js';
import { createComputeLayouts } from './compute-layouts.js';
import { createDebugGroups } from './debug-groups.js';
// WebGPU compute methods for the independent storage-buffer frontend.
import { createRenderPipelines } from './render-pipeline.js';
import { validateWGSLEntryPoints } from './wgsl.js';
import { bindingUsage } from './buffer-core.js';

const MAX_BIND_GROUPS = 4;

function invalid(path, detail) {
  const error = new Error(`${path}: ${detail}`);
  error.code = 'DOE_JS_VALIDATION';
  error.path = path;
  throw error;
}

function groupIndex(value) {
  if (!Number.isInteger(value) || value < 0 || value >= MAX_BIND_GROUPS) {
    invalid('bindGroup.index', 'outside supported group limits');
  }
  return value;
}

class GPUPipelineError extends DOMException {
  constructor(message, reason) {
    super(message, 'GPUPipelineError');
    this.reason = reason;
    if (typeof this.stack !== 'string') Error.captureStackTrace(this, GPUPipelineError);
  }
}

function validationFailure(error) {
  return error.code === 'DOE_JS_VALIDATION' || error.name === 'WGSLError' || error.name === 'OperationError';
}

function createComputeSurface(core, unwrapBuffer, assertOpen, errors) {
  const explicit = createComputeLayouts(invalid, assertOpen, errors);
  const modules = new WeakMap();
  const pipelines = new WeakMap();
  const layouts = new WeakMap();
  const groups = new WeakMap();

  function createShaderModule({ code, label = '' }) {
    assertOpen();
    if (typeof code !== 'string') throw new TypeError('shaderModule.code must be a string');
    const moduleLabel = String(label);
    let entries;
    let message;
    try {
      entries = validateWGSLEntryPoints(code);
    } catch (error) {
      if (error.name !== 'WGSLError') throw error;
      message = Object.freeze({
        type: 'error', message: error.message, lineNum: error.line, linePos: error.column,
        offset: error.offset, length: error.offset < code.length ? 1 : 0,
      });
    }
    if (message) errors.validation(message.message);
    const messages = Object.freeze(message ? [message] : []);
    const module = { label: moduleLabel, async getCompilationInfo() { return { messages }; } };
    modules.set(module, { code, entries, message });
    return module;
  }

  function pipelineObject(label, program, layout) {
    const layoutHandles = explicit.slots(layout) ?? Array.from({ length: MAX_BIND_GROUPS }, (_, index) => {
      const handle = { label: '' };
      if (program) layouts.set(handle, program.bindings.filter(binding => binding.group === index));
      return handle;
    });
    const pipeline = {
      label,
      getBindGroupLayout(index) {
        assertOpen();
        try {
          if (!program) invalid('pipeline', 'invalid compute pipeline');
          const handle = layoutHandles[groupIndex(index)];
          if (!handle) invalid('pipeline.bindGroupLayout', 'layout index is unavailable');
          return handle;
        } catch (error) {
          errors.validation(error.message);
          return { label: '' };
        }
      },
    };
    if (program) pipelines.set(pipeline, { program, layoutHandles });
    return pipeline;
  }

  function shaderEntry(descriptor, stage) {
    const module = modules.get(descriptor?.module);
    if (!module) invalid('pipeline.' + stage + '.module', 'expected a shader on this device');
    if (module.message) invalid('pipeline.' + stage + '.module', module.message.message);
    const entries = module.entries.filter(entry => entry.stage === stage);
    const entryPoint = descriptor.entryPoint ?? (entries.length === 1 ? entries[0].name : undefined);
    if (!entries.some(entry => entry.name === entryPoint)) invalid('pipeline.' + stage + '.entryPoint', 'select one entry of the requested stage');
    return { code: module.code, entryPoint, constants: descriptor.constants };
  }

  const render = core.createRenderPipeline && createRenderPipelines(core, errors, assertOpen, shaderEntry, explicit, layouts, groups, invalid,
    error => new GPUPipelineError(error.message, validationFailure(error) ? 'validation' : 'internal'));

  function buildProgram({ layout, compute }) {
    if (layout !== 'auto' && !explicit.slots(layout)) invalid('pipeline.layout', 'invalid pipeline layout');
    const { code, entryPoint, constants } = shaderEntry(compute, 'compute');
    return core.createComputeProgram(code, entryPoint, layout === 'auto' ? undefined :
      bindings => explicit.validateShader(layout, bindings), constants);
  }

  function createComputePipeline(descriptor) {
    assertOpen();
    const label = String(descriptor.label ?? '');
    const converted = { ...descriptor, compute: convertPipelineStage(descriptor.compute) };
    try { return pipelineObject(label, buildProgram(converted), descriptor.layout); }
    catch (error) {
      if (validationFailure(error)) errors.validation(error.message);
      else errors.capture(error);
      return pipelineObject(label, null);
    }
  }

  async function createComputePipelineAsync(descriptor) {
    assertOpen();
    const label = String(descriptor.label ?? '');
    const converted = { ...descriptor, compute: convertPipelineStage(descriptor.compute) };
    try { return pipelineObject(label, buildProgram(converted), descriptor.layout); }
    catch (error) {
      // The async pipeline API reports its own failures via the returned promise.
      throw new GPUPipelineError(error.message, validationFailure(error) ? 'validation' : 'internal');
    }
  }

  function bindGroupResources(layout, entries) {
    const bindings = explicit.entries(layout) ?? layouts.get(layout);
    if (!bindings) invalid('bindGroup.layout', 'expected a layout on this device');
    const resources = new Map();
    for (const entry of entries) {
      const index = entry.binding;
      const binding = bindings.find((item) => item.binding === index);
      if (!binding || resources.has(index)) invalid('bindGroup.entries', 'unexpected or duplicate binding');
      const resource = entry.resource;
      const handle = unwrapBuffer(resource?.buffer);
      if (handle.size < Math.max(4, binding.minBindingSize ?? 0) || handle.size % 4) {
        invalid('bindGroup.entries.resource', 'invalid storage binding size');
      }
      if (!(handle.usage & bindingUsage(binding)))
        invalid('bindGroup.entries.resource', binding.bufferType === 'uniform' ? 'missing UNIFORM usage' : 'missing STORAGE usage');
      if (binding.bufferType === 'uniform' && handle.size > 65536) invalid('bindGroup.entries.resource', 'uniform binding exceeds maximum size');
      if ((resource.offset ?? 0) !== 0 || (resource.size ?? handle.size) !== handle.size) {
        invalid('bindGroup.entries.resource', 'only whole storage buffers are supported');
      }
      resources.set(index, resource.buffer);
    }
    if (resources.size !== bindings.length) invalid('bindGroup.entries', 'missing required binding');
    return resources;
  }

  function createBindGroup({ layout, entries, label = '' }) {
    assertOpen();
    const group = { label: String(label) };
    // Sequence conversion takes place before device validation.
    const list = [...entries];
    try { groups.set(group, { layout, resources: bindGroupResources(layout, list) }); }
    catch (error) { errors.validation(error.message); }
    return group;
  }

  function encoderMethods(encoder, trackBuffer, beginPass, endPass, invalidateEncoder) {
    function beginComputePass(descriptor = {}) {
      const label = String(descriptor.label ?? '');
      let ownsPass = false;
      try {
        beginPass();
        ownsPass = true;
        if (descriptor.timestampWrites !== undefined) invalid('pass.timestampWrites', 'timestamps are unsupported');
      } catch (error) { invalidateEncoder(error); }
      const bound = new Map();
      let pipeline;
      let ended = false;
      function assertActive() {
        assertOpen();
        if (ended) invalid('computePass', 'already ended');
      }
      function checked(action) {
        return (...args) => {
          try {
            assertActive();
            if (!ownsPass) invalid('computePass', 'invalid pass');
            action(...args);
          } catch (error) { invalidateEncoder(error); }
        };
      }
      const debug = createDebugGroups(action => checked(action)());
      return {
        label,
        ...debug.methods,
        setPipeline: checked(handle => {
          if (!pipelines.has(handle)) invalid('computePass.pipeline', 'expected a pipeline on this device');
          pipeline = pipelines.get(handle);
        }),
        setBindGroup: checked((index, handle, offsets, start, length) => {
          groupIndex(index);
          if (start !== undefined || length !== undefined || (offsets && offsets.length !== 0)) {
            invalid('computePass.dynamicOffsets', 'dynamic offsets are unsupported');
          }
          if (handle === null) { bound.delete(index); return; }
          if (!groups.has(handle)) invalid('computePass.bindGroup', 'expected a group on this device');
          bound.set(index, groups.get(handle));
        }),
        dispatchWorkgroups: checked((x, y = 1, z = 1) => {
          if (!pipeline) invalid('dispatch.pipeline', 'no pipeline set');
          for (const [index, layout] of pipeline.layoutHandles.entries()) {
            if (!explicit.entries(layout)?.length) continue;
            const value = bound.get(index);
            if (!value || !explicit.compatible(value.layout, layout)) invalid('dispatch.bindGroup', 'missing or incompatible group');
            for (const buffer of value.resources.values()) trackBuffer(buffer);
          }
          const bindings = pipeline.program.bindings.map(({ binding, group }) => {
            const value = bound.get(group);
            if (!value || !explicit.compatible(value.layout, pipeline.layoutHandles[group])) {
              invalid('dispatch.bindGroup', `missing or incompatible group ${group}`);
            }
            return { group, binding, buffer: trackBuffer(value.resources.get(binding)) };
          });
          encoder.dispatchCompute(pipeline.program, bindings, [x, y, z]);
        }),
        end: checked(() => { endPass(); ended = true; debug.finish(); }),
      };
    }
    return { beginComputePass };
  }

  return {
    renderMethods: render?.passMethods,
    deviceMethods: {
      ...(render && { createRenderPipeline: render.createRenderPipeline, createRenderPipelineAsync: render.createRenderPipelineAsync }),
      createShaderModule, createComputePipeline, createComputePipelineAsync, createBindGroup,
      createBindGroupLayout: explicit.createBindGroupLayout, createPipelineLayout: explicit.createPipelineLayout,
    },
    encoderMethods,
  };
}

export { createComputeSurface };
