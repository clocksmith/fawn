import { convertPipelineStage } from './pipeline-stage.js';
// Public WGSL render pipelines and pass state for a single color attachment.
import { supportsColorTarget } from './render-device.js';
import { compileWGSLToSPIRV } from './wgsl-spirv.js';
import { renderStateMethods } from './render-state.js';
import { VERTEX_FORMATS } from './vulkan-formats.js';

const VERTEX = 32;
const INDEX = 16;

function scalarKind(type) {
  if (type === 'u32' || type.endsWith('u')) return 'uint';
  if (type === 'i32' || type.endsWith('i')) return 'sint';
  return 'float';
}

function vertexKind(format) {
  if (format.startsWith('uint')) return 'uint';
  if (format.startsWith('sint')) return 'sint';
  return 'float';
}

function u32(value) { return Number.isInteger(value) && value >= 0 && value <= 0xffffffff; }

export function createRenderPipelines(core, errors, assertOpen, shaderEntry, explicitLayouts, defaultLayouts, bindGroups, invalid, pipelineError) {
  const pipelines = new WeakMap();

  function compileStage(descriptor, stage) {
    const { code, entryPoint, constants } = shaderEntry(descriptor, stage);
    return compileWGSLToSPIRV(code, entryPoint, stage, constants);
  }

  function build(descriptor) {
    const { layout, vertex, fragment, primitive, multisample, depthStencil } = descriptor;
    const slots = explicitLayouts.slots(layout);
    if (layout !== 'auto' && (!slots || slots.some(slot => slot && explicitLayouts.entries(slot)?.length !== 0))) {
      invalid('renderPipeline.layout', 'expected auto or an empty explicit pipeline layout');
    }
    if (depthStencil !== undefined || (multisample?.count ?? 1) !== 1 || primitive?.unclippedDepth) {
      invalid('renderPipeline', 'expected a single-sampled color pipeline without depth state');
    }
    const targets = [...(fragment?.targets ?? [])];
    if (targets.length !== 1 || !supportsColorTarget(targets[0]?.format)) {
      invalid('renderPipeline.fragment.targets', 'expected one supported color target');
    }
    const vs = compileStage(vertex, 'vertex');
    const fs = compileStage(fragment, 'fragment');
    if (vs.bindings.length || fs.bindings.length) invalid('renderPipeline.layout', 'graphics bindings are unsupported');
    const buffers = vertex.buffers;
    const attributes = new Map();
    for (const buffer of buffers) {
      for (const { shaderLocation, format } of buffer?.attributes ?? []) {
        if (!Object.hasOwn(VERTEX_FORMATS, format)) invalid('renderPipeline.vertex.buffers', 'unknown vertex format');
        attributes.set(shaderLocation, vertexKind(format));
      }
    }
    for (const input of vs.inputs) {
      if (input.location !== undefined && attributes.get(input.location) !== scalarKind(input.type)) {
        invalid('renderPipeline.vertex', 'missing or incompatible vertex attribute at location ' + input.location);
      }
    }
    const outputs = vs.outputs ?? [vs.output];
    for (const input of fs.inputs) {
      if (input.location !== undefined && !outputs.some(output => output.location === input.location && output.type === input.type)) {
        invalid('renderPipeline.fragment', 'missing or incompatible vertex output at location ' + input.location);
      }
    }
    const color = (fs.outputs ?? [fs.output]).find(output => output?.location === 0);
    if ((color || (targets[0].writeMask ?? 15) !== 0) && color?.type !== 'vec4f') {
      invalid('renderPipeline.fragment', 'expected a four-component floating-point output at location zero');
    }
    return core.createRenderPipeline({ vertex: { ...vs, buffers }, fragment: { ...fs, targets }, primitive, multisample });
  }

  function wrapper(label, native, layout) {
    const pipeline = { label, getBindGroupLayout(index) {
      if (!arguments.length) throw new TypeError('getBindGroupLayout requires an index');
      const slot = +index >>> 0;
      const handle = { label: '' };
      if (!native || slot >= 4) errors.validation('Invalid render pipeline or bind group layout index');
      else if (layout === 'auto') defaultLayouts.set(handle, []);
      else return explicitLayouts.createBindGroupLayout({ entries: [] });
      return handle;
    } };
    if (native) pipelines.set(pipeline, native);
    return pipeline;
  }

  function convertDescriptor(descriptor) {
    if (!descriptor?.vertex?.module || descriptor.layout === undefined) {
      throw new TypeError('renderPipeline requires a layout and a vertex module');
    }
    const vertex = { ...convertPipelineStage(descriptor.vertex), buffers: Array.from(descriptor.vertex.buffers ?? [],
      buffer => buffer && { ...buffer, attributes: [...buffer.attributes] }) };
    const fragment = descriptor.fragment && { ...convertPipelineStage(descriptor.fragment), targets: [...descriptor.fragment.targets] };
    if (fragment && !fragment.module) throw new TypeError('renderPipeline.fragment.module is required');
    return { ...descriptor, label: String(descriptor.label ?? ''), vertex, fragment };
  }

  function createRenderPipeline(descriptor) {
    const converted = convertDescriptor(descriptor);
    if (errors.isLost()) return wrapper(converted.label, null);
    assertOpen();
    try { return wrapper(converted.label, build(converted), converted.layout); }
    catch (error) {
      if (error.name === 'WGSLError') errors.validation(error.message);
      else errors.capture(error);
      return wrapper(converted.label, null);
    }
  }

  async function createRenderPipelineAsync(descriptor) {
    const converted = convertDescriptor(descriptor);
    assertOpen();
    try { return wrapper(converted.label, build(converted), converted.layout); }
    catch (error) { throw pipelineError(error); }
  }

  function passMethods(commands, checked, track, attachment, maxDimension, bundles, maxDrawCount = Infinity) {
    const vertices = new Map();
    let pipeline, index, drawCount = 0;
    function countDraws(count) {
      if (count > maxDrawCount - drawCount) invalid('renderPass.maxDrawCount', 'draw count exceeds the pass limit');
      drawCount += count;
    }
    function bufferRange(buffer, offset, size, usage, align) {
      const handle = track(buffer);
      const bytes = size === undefined ? handle.size - offset : size;
      if (!(handle.usage & usage) || !Number.isSafeInteger(offset) || offset < 0 || offset % align ||
          !Number.isSafeInteger(bytes) || bytes < 0 || offset > handle.size || bytes > handle.size - offset) {
        invalid('renderPass.buffer', 'invalid buffer usage, offset or range');
      }
      return { handle, bytes };
    }
    function assertDraw(count, instances, first, firstInstance, indexed) {
      if (!pipeline || ![count, instances, first, firstInstance].every(u32)) {
        invalid('renderPass.draw', 'expected a pipeline and unsigned 32-bit draw arguments');
      }
      if (indexed && (!index || (pipeline.stripIndexFormat && index.format !== pipeline.stripIndexFormat) ||
          first + count > index.count)) invalid('renderPass.indexBuffer', 'missing or insufficient index buffer');
      for (const slot of pipeline.slots) {
        const bytes = vertices.get(slot.slot);
        if (bytes === undefined) invalid('renderPass.vertexBuffer', 'missing vertex buffer');
        if (indexed && !slot.instance) continue;
        const length = slot.instance ? instances : count;
        const start = slot.instance ? firstInstance : first;
        if (start + length && (start + length - 1) * slot.stride + slot.end > bytes) {
          invalid('renderPass.draw', 'draw exceeds the bound vertex range');
        }
      }
    }
    function recordIndirect(buffer, offset, indexed) {
      if (indexed && !core.supportsIndexedIndirect) invalid('renderPass.drawIndexedIndirect', 'unsupported by the selected transport');
      const { handle } = bufferRange(buffer, offset, indexed ? 20 : 16, 256, 4);
      assertDraw(0, 0, 0, 0, indexed);
      // The GPU applies these limits after all preceding writes to the indirect buffer.
      let maxCount = indexed ? index.count : 0xffffffff;
      let maxInstances = 0xffffffff;
      for (const slot of pipeline.slots) {
        const bytes = vertices.get(slot.slot);
        const limit = bytes < slot.end ? 0 : slot.stride ? 1 + Math.floor((bytes - slot.end) / slot.stride) : 0xffffffff;
        if (slot.instance) maxInstances = Math.min(maxInstances, limit);
        else if (!indexed) maxCount = Math.min(maxCount, limit);
      }
      countDraws(1);
      commands.push(['checkedDrawIndirect', handle, offset, maxCount, maxInstances, indexed]);
    }
    return {
      ...(bundles && {
        ...renderStateMethods(commands, checked, attachment, maxDimension),
        executeBundles(sequence) {
          const handles = [...sequence];
          checked(() => {
            bundles.replay(handles, attachment, track, commands, countDraws);
            pipeline = undefined;
            index = undefined;
            vertices.clear();
          });
        },
      }),
      setPipeline(value) { checked(() => {
        pipeline = pipelines.get(value);
        if (!pipeline) invalid('renderPass.pipeline', 'expected a valid render pipeline from this device');
        if (pipeline.colorFormat !== attachment?.format) invalid('renderPass.pipeline', 'color target and attachment formats differ');
        commands.push(['setPipeline', pipeline]);
      }); },
      setBindGroup(slot, group, offsets = []) { checked(() => {
        if (!u32(slot) || slot >= 4 || offsets.length || (group !== null && !bindGroups.has(group))) {
          invalid('renderPass.bindGroup', 'expected a bind group from this device and no dynamic offsets');
        }
      }); },
      setVertexBuffer(slot, buffer, offset = 0, size) { checked(() => {
        if (!u32(slot) || slot >= 8) invalid('renderPass.vertexBuffer', 'invalid vertex slot');
        if (buffer === null) {
          vertices.delete(slot);
          commands.push(['setVertexBuffer', slot, null]);
          return;
        }
        const { handle, bytes } = bufferRange(buffer, offset, size, VERTEX, 4);
        vertices.set(slot, bytes);
        commands.push(['setVertexBuffer', slot, handle, offset, bytes]);
      }); },
      setIndexBuffer(buffer, format, offset = 0, size) { checked(() => {
        const align = format === 'uint32' ? 4 : format === 'uint16' ? 2 : 0;
        if (!align) invalid('renderPass.indexFormat', 'expected uint16 or uint32');
        const { handle, bytes } = bufferRange(buffer, offset, size, INDEX, align);
        index = { format, count: Math.floor(bytes / align) };
        commands.push(['setIndexBuffer', handle, format, offset, bytes]);
      }); },
      draw(count, instances = 1, first = 0, firstInstance = 0) { checked(() => {
        assertDraw(count, instances, first, firstInstance, false);
        countDraws(1);
        commands.push(['draw', count, instances, first, firstInstance]);
      }); },
      drawIndirect(buffer, offset) { checked(() => recordIndirect(buffer, offset, false)); },
      drawIndexedIndirect(buffer, offset) { checked(() => recordIndirect(buffer, offset, true)); },
      drawIndexed(count, instances = 1, first = 0, baseVertex = 0, firstInstance = 0) { checked(() => {
        if (!Number.isInteger(baseVertex) || baseVertex < -(2 ** 31) || baseVertex >= 2 ** 31) {
          invalid('renderPass.drawIndexed', 'base vertex must be signed 32-bit');
        }
        assertDraw(count, instances, first, firstInstance, true);
        countDraws(1);
        commands.push(['drawIndexed', count, instances, first, baseVertex, firstInstance]);
      }); },
    };
  }
  return { createRenderPipeline, createRenderPipelineAsync, passMethods };
}
