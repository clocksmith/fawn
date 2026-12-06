import { validViewport } from './render-state.js';
// General Vulkan bindings, graphics pipelines and render passes for the JavaScript driver.
// JavaScript builds every Vulkan description, chooses dynamic state and draw order, and
// retains each object until the fences of the submissions that use it have signalled.
import { ASPECT, BLEND_FACTOR, BLEND_OP, COMPARE, CULL, DESCRIPTOR, FEATURE, FORMAT_FEATURE, FRONT_FACE,
  INDEX_FORMAT, STENCIL_OP, TEXTURE_FORMATS, TOPOLOGY, VERTEX_FORMATS, shaderStages }
  from './vulkan-formats.js';
import { invalid } from './vulkan-textures.js';
import { bindingLayoutEntry } from './compute-layouts.js';

const h = 'u64', p = 'ptr', u = 'u32', r = 'i32', v = 'void';
export const graphicsSignatures = {
  graphics_pass: [[h, p, u, p, u, p], r], destroy_render_pass: [[h, h], v],
  framebuffer_views: [[h, h, p, u, u, u, p], r], destroy_framebuffer: [[h, h], v],
  begin_pass: [[h, h, h, u, u, p, u], v], end_render: [[h], v],
  graphics_pipeline: [[h, p, p, h, h, p, u, p], r], write_image: [[h, h, u, u, h, h], v],
  vertex_buffer: [[h, u, h, 'u64'], v], index_buffer: [[h, h, 'u64', u], v],
  draw: [[h, u, u, u, u], v], draw_indexed: [[h, u, u, u, 'i32', u], v],
  draw_indirect: [[h, h, 'u64', u], v], viewport: [[h, p], v], scissor: [[h, p], v],
  blend_constants: [[h, p], v], stencil_reference: [[h, u], v],
};

const GRAPHICS = 0, UNUSED = 0xffffffff;
const LOAD = 0, CLEAR = 1, DONT_CARE = 2, STORE = 0, DISCARD = 1;
const BUFFER_INDEX = 0x10, BUFFER_VERTEX = 0x20, BUFFER_UNIFORM = 0x40, BUFFER_STORAGE = 0x80;
const BUFFER_INDIRECT = 0x100;
const TEXTURE_BINDING = 4, STORAGE_BINDING = 8, RENDER_ATTACHMENT = 16;
const ALIGN = 256;
const integer = (value, low, high) => Number.isSafeInteger(value) && value >= low && value <= high;

function descriptorType(entry) {
  if (entry.type === 'uniform') {
    return entry.hasDynamicOffset ? DESCRIPTOR['uniform-dynamic'] : DESCRIPTOR.uniform;
  }
  if (entry.type === 'storage' || entry.type === 'read-only-storage') {
    return entry.hasDynamicOffset ? DESCRIPTOR['storage-dynamic'] : DESCRIPTOR.storage;
  }
  return DESCRIPTOR[entry.type === 'comparison-sampler' ? 'sampler' : entry.type];
}
// Sample types a view of this format and aspect may bind as (WebGPU texture binding rules).
function sampleTypes(view) {
  if (view.aspect === ASPECT.STENCIL) return ['uint'];
  if (view.aspect === ASPECT.DEPTH) return ['depth', 'unfilterable-float'];
  const sample = TEXTURE_FORMATS[view.format].sample;
  return sample === 'float' ? ['float', 'unfilterable-float'] : [sample];
}

export function makeVulkanGraphics(context) {
  const { vk, ptr, device, make, check, barrier, textures, limits, features, lifetime } = context;
  const { own, acquire, releaseHold } = lifetime;

  // Bindings ------------------------------------------------------------------------------
  function createBindGroupLayout(entries) {
    const normalized = [...entries].map(entry => bindingLayoutEntry(entry, invalid))
      .sort((a, b) => a.binding - b.binding);
    if (normalized.some((entry, i) => i && normalized[i - 1].binding === entry.binding)) {
      invalid('bindGroupLayout.entries', 'duplicate binding');
    }
    if (normalized.length > 32) invalid('bindGroupLayout.entries', 'too many bindings');
    const words = Uint32Array.from(normalized.flatMap(entry =>
      [entry.binding, descriptorType(entry), shaderStages(entry.visibility)]));
    const handle = make('set_layout', device, normalized.length ? ptr(words) : null, normalized.length);
    const layout = { entries: normalized, handle, signature: JSON.stringify(normalized) };
    return own(layout, () => vk.destroy_set_layout(device, layout.handle));
  }

  function createPipelineLayout(groups) {
    const slots = [...groups];
    if (slots.length > Math.min(4, limits.sets)) invalid('pipelineLayout.bindGroupLayouts', 'too many groups');
    const empties = [];
    const layout = { groups: slots, empties };
    try {
      const handles = BigUint64Array.from(slots, group => {
        if (group) return group.handle;
        const empty = make('set_layout', device, null, 0);
        empties.push(empty);
        return empty;
      });
      layout.handle = make('pipeline_layout', device, handles.length ? ptr(handles) : null, handles.length);
    } catch (error) {
      for (const empty of empties) vk.destroy_set_layout(device, empty);
      throw error;
    }
    for (const group of slots) if (group) acquire(group);
    return own(layout, () => {
      vk.destroy_pipeline_layout(device, layout.handle);
      for (const empty of empties) vk.destroy_set_layout(device, empty);
      for (const group of slots) if (group) releaseHold(group);
    });
  }

  // entries: { binding, buffer, offset, size } | { binding, view } | { binding, sampler }
  function createBindGroup(layout, entries) {
    const list = [...entries];
    const resources = [];
    const boundTextures = [];
    const writes = [];
    const dynamic = [];
    if (list.length !== layout.entries.length) {
      invalid('bindGroup.entries', 'supply exactly one resource per layout entry');
    }
    for (const entry of layout.entries) {
      const resource = list.find(item => item.binding === entry.binding);
      if (!resource) invalid('bindGroup.entries', `missing binding ${entry.binding}`);
      const type = descriptorType(entry);
      if (entry.type === 'sampler' || entry.type === 'comparison-sampler') {
        const sampler = resource.sampler;
        if (!sampler?.handle || sampler.comparison !== (entry.type === 'comparison-sampler')) {
          invalid('bindGroup.sampler', 'sampler kind differs from the layout');
        }
        resources.push(sampler);
        writes.push(() => vk.write_image(device, set(), entry.binding, type, 0n, sampler.handle));
      } else if (entry.type === 'texture' || entry.type === 'storage-texture') {
        const view = resource.view;
        const storage = entry.type === 'storage-texture';
        if (!view?.handle || !(view.texture.usage & (storage ? STORAGE_BINDING : TEXTURE_BINDING))) {
          invalid('bindGroup.texture', 'view is missing the binding usage');
        }
        if (view.aspect === (ASPECT.DEPTH | ASPECT.STENCIL)) {
          invalid('bindGroup.texture', 'bind one aspect of a depth-stencil texture');
        }
        const mismatch = storage
          ? view.mipLevelCount !== 1 || view.format !== entry.format
          : (view.texture.sampleCount > 1) !== entry.multisampled || !sampleTypes(view).includes(entry.sampleType);
        if (view.dimension !== entry.viewDimension || mismatch) {
          invalid('bindGroup.texture', 'view dimension, format, sample type or sample count differs from the layout');
        }
        resources.push(view.texture);
        boundTextures.push(view.texture);
        writes.push(() => vk.write_image(device, set(), entry.binding, type, view.handle, 0n));
      } else {
        const { buffer, offset = 0 } = resource;
        const size = resource.size ?? (buffer ? buffer.capacity - offset : 0);
        const usage = entry.type === 'uniform' ? BUFFER_UNIFORM : BUFFER_STORAGE;
        if (!buffer?.buffer || !(buffer.usage & usage)) {
          invalid('bindGroup.buffer', 'buffer is missing the binding usage');
        }
        if (!integer(offset, 0, buffer.capacity) || offset % ALIGN ||
            !integer(size, 1, buffer.capacity - offset) ||
            (entry.type !== 'uniform' && size % 4) || size < entry.minBindingSize ||
            (entry.type === 'uniform' && size > limits.uniformRange)) {
          invalid('bindGroup.buffer', 'invalid buffer binding range');
        }
        resources.push(buffer);
        if (entry.hasDynamicOffset) dynamic.push({ buffer, offset, size });
        writes.push(() => vk.write_buffer(device, set(), entry.binding, type, buffer.buffer,
          BigInt(offset), BigInt(size)));
      }
    }
    const counts = new Map();
    for (const entry of layout.entries) {
      counts.set(descriptorType(entry), (counts.get(descriptorType(entry)) ?? 0) + 1);
    }
    // Vulkan 1.1 pools need at least one size entry, even for an empty layout.
    if (!counts.size) counts.set(DESCRIPTOR.storage, 1);
    const sizes = Uint32Array.from([...counts].flat());
    const group = { layout, resources, dynamic, textures: boundTextures };
    const sets = new BigUint64Array(1);
    const set = () => sets[0];
    group.pool = make('descriptor_pool', device, 1, ptr(sizes), counts.size);
    try {
      check(vk.sets(device, group.pool, ptr(BigUint64Array.of(layout.handle)), 1, ptr(sets)),
        'vkAllocateDescriptorSets');
      for (const write of writes) write();
    } catch (error) {
      vk.destroy_descriptor_pool(device, group.pool);
      throw error;
    }
    group.set = sets[0];
    acquire(layout);
    for (const item of resources) acquire(item);
    return own(group, () => {
      vk.destroy_descriptor_pool(device, group.pool);
      releaseHold(layout);
      for (const item of resources) releaseHold(item);
    });
  }

  // Pipelines -----------------------------------------------------------------------------
  function attachmentWords(format, samples) {
    return [textures.attachable(format).vkFormat, samples, DONT_CARE, STORE, DONT_CARE, DISCARD];
  }
  // A single-subpass render pass compatible with every pass that uses these formats and samples.
  function compatiblePass(colors, depthFormat, samples) {
    const words = [], refs = [];
    colors.forEach(format => {
      if (format) {
        refs.push(words.length / 6);
        words.push(...attachmentWords(format, samples));
      } else refs.push(UNUSED);
    });
    for (let i = 0; i < colors.length; i++) refs.push(UNUSED);
    if (depthFormat) {
      refs.push(words.length / 6);
      words.push(...attachmentWords(depthFormat, samples));
    } else refs.push(UNUSED);
    return make('graphics_pass', device, ptr(Uint32Array.from(words)), words.length / 6,
      ptr(Uint32Array.from(refs)), colors.length);
  }

  function blendWords(target) {
    const writeMask = target.writeMask ?? 0xf;
    if (!integer(writeMask, 0, 0xf)) invalid('fragment.targets.writeMask', 'invalid write mask');
    if (!target.blend) return [writeMask, 0, 1, 0, 0, 1, 0, 0];
    const factor = name => {
      const value = BLEND_FACTOR[name];
      if (value === undefined) invalid('fragment.targets.blend', `unsupported blend factor ${name}`);
      return value;
    };
    const component = ({ operation = 'add', srcFactor = 'one', dstFactor = 'zero' } = {}) => {
      if (BLEND_OP[operation] === undefined) {
        invalid('fragment.targets.blend', `unsupported operation ${operation}`);
      }
      if ((operation === 'min' || operation === 'max') && (srcFactor !== 'one' || dstFactor !== 'one')) {
        invalid('fragment.targets.blend', 'min and max use factors one');
      }
      return [factor(srcFactor), factor(dstFactor), BLEND_OP[operation]];
    };
    const [sc, dc, co] = component(target.blend.color);
    const [sa, da, ao] = component(target.blend.alpha);
    return [writeMask, 1, sc, dc, co, sa, da, ao];
  }
  function stencilFace(face = {}) {
    const { compare = 'always', failOp = 'keep', depthFailOp = 'keep', passOp = 'keep' } = face;
    const ops = [STENCIL_OP[failOp], STENCIL_OP[passOp], STENCIL_OP[depthFailOp], COMPARE[compare]];
    if (ops.includes(undefined)) invalid('depthStencil.stencil', 'unsupported stencil state');
    return ops;
  }

  function createRenderPipeline(desc) {
    const { layout, vertex, fragment, primitive = {}, depthStencil, multisample = {} } = desc;
    if (!layout?.handle) invalid('renderPipeline.layout', 'expected a pipeline layout');
    if (!(vertex?.spirv instanceof Uint32Array)) invalid('renderPipeline.vertex', 'expected SPIR-V words');
    if (fragment && !(fragment.spirv instanceof Uint32Array)) {
      invalid('renderPipeline.fragment', 'expected SPIR-V words');
    }
    const { topology = 'triangle-list', stripIndexFormat, frontFace = 'ccw', cullMode = 'none',
      unclippedDepth = false } = primitive;
    if (TOPOLOGY[topology] === undefined || FRONT_FACE[frontFace] === undefined || CULL[cullMode] === undefined) {
      invalid('renderPipeline.primitive', 'unsupported primitive state');
    }
    const strip = topology.endsWith('-strip');
    if (stripIndexFormat !== undefined && (!strip || !INDEX_FORMAT[stripIndexFormat])) {
      invalid('renderPipeline.primitive.stripIndexFormat', 'only strip topologies take an index format');
    }
    if (unclippedDepth && !(features & FEATURE.depthClamp)) {
      invalid('renderPipeline.primitive', 'unclippedDepth is unsupported');
    }
    const { count: samples = 1, mask = 0xffffffff, alphaToCoverageEnabled = false } = multisample;
    if (samples !== 1 && samples !== 4) invalid('renderPipeline.multisample.count', 'expected 1 or 4');
    if (!integer(mask, 0, 0xffffffff)) invalid('renderPipeline.multisample.mask', 'expected a 32-bit mask');
    const targets = fragment ? [...fragment.targets] : [];
    if (targets.length > Math.min(8, limits.colorAttachments)) invalid('fragment.targets', 'too many color targets');
    const colors = targets.map(target => target?.format ?? null);
    if (!colors.some(Boolean) && !depthStencil) {
      invalid('renderPipeline', 'expected a color target or depth-stencil state');
    }
    for (const [i, target] of targets.entries()) {
      if (!target) continue;
      const info = TEXTURE_FORMATS[target.format];
      if (info?.aspects !== ASPECT.COLOR) invalid('fragment.targets.format', 'expected a color format');
      textures.attachable(target.format);
      const blendable = info.sample === 'float' && textures.resolveFormat(target.format, FORMAT_FEATURE.blend);
      if (target.blend && !blendable) {
        invalid(`fragment.targets[${i}].blend`, 'format is not blendable');
      }
    }
    const blends = targets.map(target => target ? blendWords(target) : [0, 0, 1, 0, 0, 1, 0, 0]);
    const distinct = new Set(blends.filter((_, i) => targets[i]).map(String)).size;
    if (!(features & FEATURE.independentBlend) && distinct > 1) {
      invalid('fragment.targets', 'independent blend is unsupported by the adapter');
    }
    if (alphaToCoverageEnabled && (samples === 1 || !targets[0])) {
      invalid('multisample.alphaToCoverageEnabled', 'needs a multisampled first target');
    }
    let depthWords = [0, 0, 7, 0, 0, 0, 0, 7, 0, 0, 0, 7, 0, 0, 0, 0, 0, 0];
    const depthFormat = depthStencil?.format ?? null;
    if (depthStencil) {
      const info = TEXTURE_FORMATS[depthFormat];
      if (!info || info.aspects === ASPECT.COLOR) invalid('depthStencil.format', 'expected a depth or stencil format');
      const { depthWriteEnabled = false, depthCompare = 'always', stencilReadMask = 0xffffffff,
        stencilWriteMask = 0xffffffff, depthBias = 0, depthBiasSlopeScale = 0, depthBiasClamp = 0 } = depthStencil;
      if (COMPARE[depthCompare] === undefined) invalid('depthStencil.depthCompare', 'unsupported compare');
      if (!(info.aspects & ASPECT.DEPTH) && (depthWriteEnabled || depthCompare !== 'always')) {
        invalid('depthStencil', 'depth state needs a depth aspect');
      }
      if (!integer(depthBias, -(2 ** 31), 2 ** 31 - 1) || !Number.isFinite(depthBiasSlopeScale) ||
          !Number.isFinite(depthBiasClamp) || (depthBiasClamp && !(features & FEATURE.depthBiasClamp))) {
        invalid('depthStencil.depthBias', 'unsupported depth bias');
      }
      const front = stencilFace(depthStencil.stencilFront), back = stencilFace(depthStencil.stencilBack);
      const stencil = (info.aspects & ASPECT.STENCIL) && (front.join() !== '0,0,0,7' || back.join() !== '0,0,0,7');
      const float = new Float32Array(2), bits = new Uint32Array(float.buffer);
      float[0] = depthBiasSlopeScale;
      float[1] = depthBiasClamp;
      depthWords = [info.aspects & ASPECT.DEPTH ? 1 : 0, depthWriteEnabled ? 1 : 0, COMPARE[depthCompare],
        stencil ? 1 : 0, ...front, ...back,
        stencilReadMask >>> 0, stencilWriteMask >>> 0, depthBias >>> 0, bits[0], bits[1], unclippedDepth ? 1 : 0];
    } else if (unclippedDepth) depthWords[17] = 1;
    const buffers = [...(vertex.buffers ?? [])];
    if (buffers.length > Math.min(8, limits.vertexBindings)) invalid('vertex.buffers', 'too many vertex buffers');
    const bindingWords = [], attributeWords = [], slots = [], locations = new Set();
    for (const [slot, layoutEntry] of buffers.entries()) {
      if (!layoutEntry) continue;
      const { arrayStride, stepMode = 'vertex', attributes } = layoutEntry;
      if (!integer(arrayStride, 0, 2048) || arrayStride % 4 || !['vertex', 'instance'].includes(stepMode)) {
        invalid('vertex.buffers', 'invalid stride or step mode');
      }
      let end = 0;
      for (const { format, offset, shaderLocation } of attributes) {
        const vertexFormat = VERTEX_FORMATS[format];
        if (!vertexFormat || !integer(offset, 0, 2048) || offset % Math.min(4, vertexFormat[1]) ||
            (arrayStride && offset + vertexFormat[1] > arrayStride) || !integer(shaderLocation, 0, 15) ||
            locations.has(shaderLocation)) {
          invalid('vertex.buffers.attributes', 'invalid vertex attribute');
        }
        locations.add(shaderLocation);
        end = Math.max(end, offset + vertexFormat[1]);
        attributeWords.push(shaderLocation, slot, vertexFormat[0], offset);
      }
      bindingWords.push(slot, arrayStride, stepMode === 'instance' ? 1 : 0);
      slots.push({ slot, stride: arrayStride, instance: stepMode === 'instance', end });
    }
    const state = Uint32Array.from([TOPOLOGY[topology], strip && stripIndexFormat ? 1 : 0, CULL[cullMode],
      FRONT_FACE[frontFace], samples, mask >>> 0, alphaToCoverageEnabled ? 1 : 0, ...depthWords.slice(0, 4),
      ...depthWords.slice(4, 12), ...depthWords.slice(12, 18), targets.length, ...blends.flat(),
      bindingWords.length / 3, ...bindingWords, attributeWords.length / 4, ...attributeWords]);
    const modules = new BigUint64Array(2);
    let pass;
    try {
      modules[0] = make('shader', device, ptr(vertex.spirv), BigInt(vertex.spirv.byteLength));
      if (fragment) modules[1] = make('shader', device, ptr(fragment.spirv), BigInt(fragment.spirv.byteLength));
      pass = compatiblePass(colors, depthFormat, samples);
      const entryPoints = `${vertex.entryPoint ?? 'main'}\0${fragment?.entryPoint ?? 'main'}\0`;
      const handle = make('graphics_pipeline', device, ptr(modules), ptr(new TextEncoder().encode(entryPoints)),
        layout.handle, pass, ptr(state), state.length);
      const pipeline = { layout, colors, depthFormat, samples, slots, stripIndexFormat, handle,
        writesDepth: Boolean(depthStencil?.depthWriteEnabled) };
      acquire(layout);
      return own(pipeline, () => {
        vk.destroy_pipeline(device, pipeline.handle);
        releaseHold(layout);
      });
    } finally {
      if (pass) vk.destroy_render_pass(device, pass);
      for (const module of modules) if (module) vk.destroy_shader(device, module);
    }
  }

  // Render passes -------------------------------------------------------------------------
  // Single-color operations from the frontend carry { texture, view, loadOp, storeOp, clearValue }.
  function normalize(pass) {
    if (pass.colorAttachments) return pass;
    const { view, loadOp, storeOp, clearValue } = pass;
    return { colorAttachments: [{ view, loadOp, storeOp, clearValue }], commands: pass.commands ?? [] };
  }
  function attachmentView(view, path) {
    if (!view?.handle || !(view.texture.usage & RENDER_ATTACHMENT) || view.mipLevelCount !== 1 ||
        view.arrayLayerCount !== 1 || !['2d', '2d-array'].includes(view.dimension)) {
      invalid(path, 'expected a single-subresource 2D render attachment view');
    }
    return view;
  }
  function clearWords(words, index, format, value) {
    const sample = TEXTURE_FORMATS[format].sample;
    const values = value === undefined ? [0, 0, 0, 0] : colorValues(value);
    if (values.length !== 4 || !values.every(Number.isFinite)) {
      invalid('colorAttachment.clearValue', 'expected four finite values');
    }
    const view = sample === 'uint' ? new Uint32Array(words.buffer, index * 16, 4)
      : sample === 'sint' ? new Int32Array(words.buffer, index * 16, 4) : new Float32Array(words.buffer, index * 16, 4);
    view.set(values.map(n => sample === 'uint' || sample === 'sint' ? Math.trunc(n) : n));
  }
  function colorValues(value) {
    return value[Symbol.iterator] ? [...value] : [value.r, value.g, value.b, value.a];
  }
  function setViewport(command, x, y, width, height, minDepth, maxDepth) {
    // WebGPU's framebuffer y axis points down with NDC y up; flip it with a negative height.
    vk.viewport(command, ptr(Float32Array.of(x, y + height, width, -height, minDepth, maxDepth)));
  }

  function recordRenderPass(command, input, initialized, transient, used) {
    const pass = normalize(input);
    const colors = [...pass.colorAttachments];
    if (!colors.some(Boolean) && !pass.depthStencilAttachment) invalid('renderPass', 'expected an attachment');
    if (colors.length > Math.min(8, limits.colorAttachments)) {
      invalid('renderPass.colorAttachments', 'too many attachments');
    }
    const words = [], refs = [], views = [], resolveRefs = [], discards = [];
    let extent, samples;
    function admit(view, path) {
      attachmentView(view, path);
      if (extent && (extent[0] !== view.width || extent[1] !== view.height)) {
        invalid(path, 'attachment extents differ');
      }
      extent = [view.width, view.height];
      textures.initialize(command, view.texture, initialized);
      used.add(view.texture);
      views.push(view.handle);
      return words.length / 6;
    }
    const clears = [];
    for (const [i, color] of colors.entries()) {
      if (!color) { refs.push(UNUSED); resolveRefs.push(UNUSED); continue; }
      const view = color.view;
      const path = `renderPass.colorAttachments[${i}]`;
      if (TEXTURE_FORMATS[view?.format]?.aspects !== ASPECT.COLOR) invalid(path, 'expected a color view');
      if (!['load', 'clear'].includes(color.loadOp) || !['store', 'discard'].includes(color.storeOp)) {
        invalid(path, 'invalid load or store operation');
      }
      if (samples !== undefined && samples !== view.texture.sampleCount) invalid(path, 'sample counts differ');
      samples = view.texture.sampleCount;
      refs.push(admit(view, path));
      words.push(view.texture.vkFormat, samples, color.loadOp === 'clear' ? CLEAR : LOAD,
        color.storeOp === 'discard' ? DISCARD : STORE, DONT_CARE, DISCARD);
      clears.push([color.clearValue, view.format]);
      if (color.storeOp === 'discard') discards.push([view, ASPECT.COLOR]);
      const target = color.resolveTarget;
      if (target) {
        if (samples !== 4 || target.texture.sampleCount !== 1 || target.format !== view.format) {
          invalid(`${path}.resolveTarget`, 'resolve needs a multisampled source and one-sample target of its format');
        }
        resolveRefs.push(admit(target, `${path}.resolveTarget`));
        words.push(target.texture.vkFormat, 1, DONT_CARE, STORE, DONT_CARE, DISCARD);
        clears.push(null);
      } else resolveRefs.push(UNUSED);
    }
    const depth = pass.depthStencilAttachment;
    let depthRef = UNUSED;
    if (depth) {
      const view = depth.view;
      const aspects = TEXTURE_FORMATS[view?.format]?.aspects;
      const path = 'renderPass.depthStencilAttachment';
      if (!aspects || aspects === ASPECT.COLOR || view.aspect !== aspects) {
        invalid(path, 'expected a depth view of all aspects');
      }
      if (samples !== undefined && samples !== view.texture.sampleCount) invalid(path, 'sample counts differ');
      samples = view.texture.sampleCount;
      const ops = (has, readOnly, load, store, path) => {
        if (!has || readOnly) {
          if (has && (load !== undefined || store !== undefined)) invalid(path, 'read-only aspects take no operations');
          return [LOAD, STORE];
        }
        if (!['load', 'clear'].includes(load) || !['store', 'discard'].includes(store)) {
          invalid(path, 'invalid operations');
        }
        return [load === 'clear' ? CLEAR : LOAD, store === 'discard' ? DISCARD : STORE];
      };
      const [depthLoad, depthStore] = ops(aspects & ASPECT.DEPTH, depth.depthReadOnly, depth.depthLoadOp,
        depth.depthStoreOp, `${path}.depth`);
      const [stencilLoad, stencilStore] = ops(aspects & ASPECT.STENCIL, depth.stencilReadOnly, depth.stencilLoadOp,
        depth.stencilStoreOp, `${path}.stencil`);
      const depthClear = depth.depthClearValue ?? 0;
      if (aspects & ASPECT.DEPTH && depthLoad === CLEAR && !(depthClear >= 0 && depthClear <= 1)) {
        invalid(`${path}.depthClearValue`, 'expected a value in [0, 1]');
      }
      depthRef = admit(view, path);
      words.push(view.texture.vkFormat, samples, depthLoad, depthStore, stencilLoad, stencilStore);
      clears.push([{ depth: depthClear, stencil: (depth.stencilClearValue ?? 0) >>> 0 }, view.format]);
      const discarded = (depthStore === DISCARD ? ASPECT.DEPTH : 0) |
        (stencilStore === DISCARD && aspects & ASPECT.STENCIL ? ASPECT.STENCIL : 0);
      if (discarded) discards.push([view, discarded]);
    }
    // Layout transitions cannot be recorded inside a render pass.
    for (const [op, , group] of pass.commands ?? []) {
      if (op !== 'setBindGroup' || !group?.textures) continue;
      for (const texture of group.textures) textures.initialize(command, texture, initialized);
    }
    const renderPass = make('graphics_pass', device, ptr(Uint32Array.from(words)), words.length / 6,
      ptr(Uint32Array.from([...refs, ...resolveRefs, depthRef])), colors.length);
    const resources = { pass: renderPass };
    transient.push(resources);
    resources.framebuffer = make('framebuffer_views', device, renderPass, ptr(BigUint64Array.from(views)),
      views.length, extent[0], extent[1]);
    const clearData = new Uint32Array(4 * clears.length);
    clears.forEach((entry, index) => {
      if (!entry) return;
      const [value, format] = entry;
      if (TEXTURE_FORMATS[format].aspects === ASPECT.COLOR) clearWords(clearData, index, format, value);
      else {
        new Float32Array(clearData.buffer, index * 16, 1)[0] = value.depth;
        clearData[index * 4 + 1] = value.stencil;
      }
    });
    const [width, height] = extent;
    vk.begin_pass(command, renderPass, resources.framebuffer, width, height, ptr(clearData), clears.length);
    setViewport(command, 0, 0, width, height, 0, 1);
    vk.scissor(command, ptr(Uint32Array.of(0, 0, width, height)));
    vk.blend_constants(command, ptr(new Float32Array(4)));
    vk.stencil_reference(command, 0);
    const target = { colors: colors.map(color => color?.view.format ?? null), samples, width, height,
      depthFormat: depth?.view.format ?? null, depthReadOnly: depth?.depthReadOnly };
    try {
      recordDraws(command, pass.commands ?? [], target, used);
    } finally {
      vk.end_render(command);
    }
    barrier(command);
    if (discards.length) {
      // Vulkan leaves DONT_CARE contents undefined; WebGPU reads zeros after a discard.
      for (const [view, aspect] of discards) {
        textures.clearRange(command, view.texture, aspect, view.baseMipLevel, 1, view.baseArrayLayer, 1);
      }
      barrier(command);
    }
  }

  function compatible(pipeline, target) {
    return pipeline.samples === target.samples && pipeline.depthFormat === target.depthFormat &&
      pipeline.colors.length === target.colors.length &&
      pipeline.colors.every((format, i) => format === target.colors[i]);
  }
  function rangeCheck(binding, first, count, path) {
    if (first + count === 0) return;
    const last = (first + count - 1) * binding.slot.stride + binding.slot.end;
    if (last > binding.size) invalid(path, 'vertex range exceeds the bound buffer');
  }

  function recordDraws(command, commands, target, used) {
    let pipeline = null, index = null, dirty = true;
    const groups = [], vertices = new Map();
    let emptyViewport = false, scissor = Uint32Array.of(0, 0, target.width, target.height);
    const emptyScissor = new Uint32Array(4);
    function bindBuffer(buffer, usage, offset, size, path) {
      if (!buffer?.buffer || !(buffer.usage & usage)) invalid(path, 'buffer is missing the required usage');
      const bound = size ?? buffer.capacity - offset;
      if (!integer(offset, 0, buffer.capacity) || !integer(bound, 0, buffer.capacity - offset)) {
        invalid(path, 'range exceeds buffer');
      }
      used.add(buffer);
      return bound;
    }
    function ready(indexed, path) {
      if (!pipeline) invalid(path, 'no pipeline is set');
      for (const [slot, layout] of pipeline.layout.groups.entries()) {
        const bound = groups[slot];
        if (!layout) continue;
        if (!bound || (bound.group.layout !== layout && bound.group.layout.signature !== layout.signature)) {
          invalid(path, `bind group ${slot} is missing or incompatible`);
        }
      }
      for (const slot of pipeline.slots) {
        if (!vertices.has(slot.slot)) invalid(path, `vertex buffer ${slot.slot} is unset`);
      }
      if (indexed && !index) invalid(path, 'no index buffer is set');
      if (indexed && pipeline.stripIndexFormat && pipeline.stripIndexFormat !== index.format) {
        invalid(path, 'index format differs from the strip index format');
      }
      if (dirty) {
        for (const [slot, layout] of pipeline.layout.groups.entries()) {
          if (!layout) continue;
          const { group, offsets } = groups[slot];
          vk.bind_sets(command, GRAPHICS, pipeline.layout.handle, slot, ptr(BigUint64Array.of(group.set)),
            1, offsets.length ? ptr(offsets) : null, offsets.length);
        }
        dirty = false;
      }
    }
    for (const item of commands) {
      const [op, ...args] = item;
      const path = `renderPass.${op}`;
      switch (op) {
      case 'resetBindings':
        pipeline = null;
        index = null;
        dirty = true;
        groups.length = 0;
        vertices.clear();
        break;
      case 'setPipeline': {
        const [next] = args;
        if (!next?.handle || !compatible(next, target)) {
          invalid(path, 'pipeline is incompatible with the attachments');
        }
        if (target.depthReadOnly && next.writesDepth) invalid(path, 'pipeline writes a read-only depth aspect');
        used.add(next);
        if (next !== pipeline) dirty = true;
        pipeline = next;
        vk.bind_pipeline(command, GRAPHICS, next.handle);
        break;
      }
      case 'setBindGroup': {
        const [slot, group, dynamicOffsets = []] = args;
        if (!integer(slot, 0, 3)) invalid(path, 'group index exceeds the limit');
        if (group === null) { delete groups[slot]; break; }
        if (!group?.set) invalid(path, 'expected a bind group');
        const offsets = Uint32Array.from(dynamicOffsets);
        if (offsets.length !== group.dynamic.length) invalid(path, 'dynamic offset count differs from the layout');
        group.dynamic.forEach(({ buffer, offset, size }, i) => {
          if (offsets[i] % ALIGN || offset + offsets[i] + size > buffer.capacity) {
            invalid(path, 'dynamic offset exceeds buffer');
          }
        });
        used.add(group);
        groups[slot] = { group, offsets };
        dirty = true;
        break;
      }
      case 'setVertexBuffer': {
        const [slot, buffer, offset = 0, size] = args;
        if (!integer(slot, 0, 15) || offset % 4) invalid(path, 'invalid slot or offset');
        if (buffer === null) { vertices.delete(slot); break; }
        const bound = bindBuffer(buffer, BUFFER_VERTEX, offset, size, path);
        vertices.set(slot, { size: bound });
        // Vulkan offsets must point inside an allocation even for an empty WebGPU range.
        const native = bound ? buffer : context.emptyDrawBuffer();
        used.add(native);
        vk.vertex_buffer(command, slot, native.buffer, bound ? BigInt(offset) : 0n);
        break;
      }
      case 'setIndexBuffer': {
        const [buffer, format, offset = 0, size] = args;
        const indexFormat = INDEX_FORMAT[format];
        if (!indexFormat || offset % indexFormat[1]) invalid(path, 'invalid index format or offset');
        const bound = bindBuffer(buffer, BUFFER_INDEX, offset, size, path);
        index = { format, count: Math.floor(bound / indexFormat[1]) };
        const native = bound ? buffer : context.emptyDrawBuffer();
        used.add(native);
        vk.index_buffer(command, native.buffer, bound ? BigInt(offset) : 0n, indexFormat[0]);
        break;
      }
      case 'setViewport': {
        const [x, y, width, height, minDepth, maxDepth] = args;
        if (!validViewport(x, y, width, height, minDepth, maxDepth, limits.imageDimension2D)) {
          invalid(path, 'viewport exceeds device bounds');
        }
        // Vulkan requires nonzero viewport width. An empty scissor covers a zero-area WebGPU viewport.
        const empty = !width || !height;
        if (empty !== emptyViewport) vk.scissor(command, ptr(empty ? emptyScissor : scissor));
        emptyViewport = empty;
        if (!empty) setViewport(command, x, y, width, height, minDepth, maxDepth);
        break;
      }
      case 'setScissorRect': {
        const [x, y, width, height] = args;
        if (![x, y, width, height].every(n => integer(n, 0, 0xffffffff)) || x + width > target.width ||
            y + height > target.height) {
          invalid(path, 'scissor is outside the attachments');
        }
        scissor = Uint32Array.of(x, y, width, height);
        if (!emptyViewport) vk.scissor(command, ptr(scissor));
        break;
      }
      case 'setBlendConstant': {
        const values = colorValues(args[0]);
        if (values.length !== 4 || !values.every(Number.isFinite)) invalid(path, 'expected four finite values');
        vk.blend_constants(command, ptr(Float32Array.from(values)));
        break;
      }
      case 'setStencilReference':
        if (!integer(args[0], 0, 0xffffffff)) invalid(path, 'expected an unsigned 32-bit reference');
        vk.stencil_reference(command, args[0]);
        break;
      case 'draw': {
        const [vertexCount, instanceCount = 1, firstVertex = 0, firstInstance = 0] = args;
        if (![vertexCount, instanceCount, firstVertex, firstInstance].every(n => integer(n, 0, 0xffffffff))) {
          invalid(path, 'expected unsigned 32-bit counts');
        }
        ready(false, path);
        for (const slot of pipeline.slots) {
          const binding = { slot, size: vertices.get(slot.slot).size };
          if (slot.instance) rangeCheck(binding, firstInstance, instanceCount, path);
          else rangeCheck(binding, firstVertex, vertexCount, path);
        }
        vk.draw(command, vertexCount, instanceCount, firstVertex, firstInstance);
        break;
      }
      case 'drawIndexed': {
        const [indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0] = args;
        const counts = [indexCount, instanceCount, firstIndex, firstInstance];
        if (!counts.every(n => integer(n, 0, 0xffffffff)) ||
            !integer(baseVertex, -(2 ** 31), 2 ** 31 - 1)) {
          invalid(path, 'expected 32-bit counts and base vertex');
        }
        ready(true, path);
        if (firstIndex + indexCount > index.count) invalid(path, 'index range exceeds the bound index buffer');
        // Robust buffer access bounds vertex fetches addressed by GPU-resident indices.
        for (const slot of pipeline.slots) {
          if (!slot.instance) continue;
          rangeCheck({ slot, size: vertices.get(slot.slot).size }, firstInstance, instanceCount, path);
        }
        vk.draw_indexed(command, indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
        break;
      }
      case 'drawIndirect':
      case 'drawIndexedIndirect': {
        const indexed = op === 'drawIndexedIndirect';
        const [buffer, offset] = args;
        if (!integer(offset, 0, 2 ** 52) || offset % 4) invalid(path, 'indirect offset must be 4-byte aligned');
        bindBuffer(buffer, BUFFER_INDIRECT, offset, indexed ? 20 : 16, path);
        if (!(features & FEATURE.drawIndirectFirstInstance)) {
          invalid(path, 'indirect first instance is unsupported');
        }
        ready(indexed, path);
        if (indexed && !(context.checkedIndexBounds.get(buffer) <= index.count && offset === 0)) {
          invalid(path, 'indexed indirect arguments must be GPU-checked for the bound index range');
        }
        if (indexed && vk.draw_indexed_indirect_robust) vk.draw_indexed_indirect_robust(command, buffer.buffer, BigInt(offset));
        else vk.draw_indirect(command, buffer.buffer, BigInt(offset), indexed ? 1 : 0);
        break;
      }
      default:
        invalid('renderPass', `unsupported command ${String(op)}`);
      }
    }
  }

  return { createBindGroupLayout, createPipelineLayout, createBindGroup, createRenderPipeline, recordRenderPass };
}
