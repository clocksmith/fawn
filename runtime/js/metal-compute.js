// Compute pipelines and compute pass encoding.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { STAGE } from './metal-bindings.js';
import { OP } from './metal-stream.js';
import { generateMSL } from './wgsl.js';

const MAX_BIND_GROUPS = 8;
const IMMEDIATE_WORDS = 16;
const IMMEDIATES_SLOT = 29;
const SIZES_SLOT = 30;
const FUNCTION_CACHE_LIMIT = 128;
const TWO_32 = 2 ** 32;
const encoder = new TextEncoder();

/** Compiled shader functions by their Metal source. Metal keeps what a pipeline needs, so eviction is safe. */
class MetalFunctions {
  constructor(native, device) {
    this.native = native;
    this.device = device;
    this.cache = new Map();
  }

  get(stage, layout) {
    const slots = layout.slots[STAGE[stage.stage]];
    const slot = (group, binding) => slots.get(`${group}/${binding}`);
    const { msl, entryPoint, usesBufferSizes } = generateMSL(stage.module, stage, { slot });
    let handle = this.cache.get(msl);
    if (!handle) handle = this.compile(msl, entryPoint);
    return { handle, usesBufferSizes };
  }

  compile(msl, entryPoint) {
    const { native } = this;
    const source = encoder.encode(msl), name = encoder.encode(entryPoint);
    const library = native.library(this.device, source, source.length, 0);
    if (!library) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
    const handle = native.function(library, name, name.length);
    native.release(library);
    if (!handle) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
    if (this.cache.size >= FUNCTION_CACHE_LIMIT) {
      const [oldest, function_] = this.cache.entries().next().value;
      this.cache.delete(oldest);
      native.release(function_);
    }
    this.cache.set(msl, handle);
    return handle;
  }
}

function createComputePipeline(native, device, functions, { layout, compute }) {
  const { handle: code, usesBufferSizes } = functions.get(compute, layout);
  const limits = new Uint32Array(3);
  const handle = native.compute_pipeline(device, code, limits);
  if (!handle) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
  const { workgroupSize } = compute.reflection;
  const threads = workgroupSize[0] * workgroupSize[1] * workgroupSize[2];
  if (threads > limits[0]) {
    native.release(handle);
    throw new DriverError(DRIVER_ERROR.INTERNAL, `Metal runs at most ${limits[0]} invocations of this shader per workgroup, not ${threads}`);
  }
  return { handle, layout, usesBufferSizes, workgroupSize };
}

/** Compute state that is bound in the open encoder, so that repeated state costs nothing. */
class MetalComputeEncoder {
  constructor(queue, images) {
    this.queue = queue;
    this.images = images;
    this.groups = Array(MAX_BIND_GROUPS).fill(null);
    this.offsets = Array.from({ length: MAX_BIND_GROUPS }, () => []);
    this.isDirty = Array(MAX_BIND_GROUPS).fill(true);
    this.boundBases = Array(MAX_BIND_GROUPS).fill(null);
    this.sizes = new Uint32Array(SIZES_SLOT);
    this.immediates = new Uint32Array(IMMEDIATE_WORDS);
    this.pipeline = null;
    this.boundPipeline = null;
  }

  /** Start a WebGPU pass. A compute encoder that is still open keeps its native state. */
  begin() {
    this.open();
    this.pipeline = null;
    this.immediates.fill(0);
    this.areImmediatesDirty = true;
  }

  /** Clears of new textures can end the encoder in the middle of a pass. A new one starts with nothing bound. */
  open() {
    if (!this.queue.stream.open(OP.COMPUTE)) return;
    this.boundPipeline = null;
    this.boundBases.fill(null);
    this.areSizesDirty = this.areImmediatesDirty = true;
  }

  setPipeline(pipeline) { this.pipeline = pipeline; }

  setGroup(index, group, commands, first, count) {
    const offsets = this.offsets[index];
    let isSame = group === this.groups[index] && offsets.length === count;
    for (let i = 0; i < count; i++) {
      isSame &&= offsets[i] === commands[first + i];
      offsets[i] = commands[first + i];
    }
    offsets.length = count;
    this.groups[index] = group;
    if (!isSame) this.isDirty[index] = true;
  }

  setImmediates(offset, words) {
    this.immediates.set(words, offset / 4);
    this.areImmediatesDirty = true;
  }

  /** Bring the encoder up to date with the pipeline and bind groups before a dispatch. */
  prepare() {
    const { pipeline, queue: { stream, serial } } = this;
    const { layout } = pipeline;
    for (let i = 0; i < layout.groupCount; i++) {
      if (this.groups[i]) for (const view of this.groups[i].views) if (view.texture.missing) this.images.ensureView(view);
    }
    this.open();
    if (pipeline !== this.boundPipeline) {
      stream.one(OP.COMPUTE_PIPELINE, pipeline.handle);
      this.areSizesDirty = true;
      this.boundPipeline = pipeline;
    }
    const bases = layout.bases[STAGE.compute];
    for (let i = 0; i < layout.groupCount; i++) {
      const group = this.groups[i], base = bases[i];
      if (!group) continue;
      const bound = this.boundBases[i];
      const isPlaced = bound && bound.buffers === base.buffers && bound.textures === base.textures && bound.samplers === base.samplers;
      if (this.isDirty[i] || !isPlaced) this.bind(group.stages[STAGE.compute], base, this.offsets[i]);
      this.isDirty[i] = false;
      this.boundBases[i] = base;
      for (const buffer of group.buffers) buffer.use = serial;
      for (const buffer of group.written) buffer.version++;
      for (const view of group.views) view.texture.use = serial;
    }
    if (pipeline.usesBufferSizes && this.areSizesDirty) {
      stream.bytes(OP.COMPUTE_BYTES, SIZES_SLOT, this.sizes, this.countSizes(bases));
      this.areSizesDirty = false;
    }
    if (layout.immediateSize && this.areImmediatesDirty) {
      stream.bytes(OP.COMPUTE_BYTES, IMMEDIATES_SLOT, this.immediates, layout.immediateSize / 4);
      this.areImmediatesDirty = false;
    }
  }

  bind({ buffers, sizes, dynamic, textures, samplers }, base, offsets) {
    const { stream } = this.queue;
    if (sizes.length) {
      stream.range(OP.COMPUTE_BUFFERS, base.buffers, sizes.length, buffers);
      const first = stream.length - buffers.length;
      for (const { word, index, offset } of dynamic) {
        const total = offset + offsets[index];
        stream.words[first + word] = total % TWO_32;
        stream.words[first + word + 1] = total / TWO_32;
      }
      this.sizes.set(sizes, base.buffers);
      this.areSizesDirty = true;
    }
    if (textures.length) stream.range(OP.COMPUTE_TEXTURES, base.textures, textures.length, textures);
    if (samplers.length) stream.range(OP.COMPUTE_SAMPLERS, base.samplers, samplers.length, samplers);
  }

  countSizes(bases) {
    let count = 0;
    bases.forEach((base, i) => {
      if (this.groups[i]) count = Math.max(count, base.buffers + this.groups[i].stages[STAGE.compute].sizes.length);
    });
    return count;
  }

  dispatch(x, y, z) {
    this.prepare();
    this.queue.stream.dispatch(x, y, z, this.pipeline.workgroupSize);
  }

  dispatchIndirect(buffer, offset) {
    this.prepare();
    buffer.use = this.queue.serial;
    this.queue.stream.dispatchIndirect(buffer.handle, offset, this.pipeline.workgroupSize);
  }
}

export { MetalComputeEncoder, MetalFunctions, createComputePipeline };
