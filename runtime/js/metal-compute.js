// Compute pipelines and compute pass encoding.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { STAGE } from './metal-bindings.js';
import { OP } from './metal-stream.js';
import { BoundState, StageTables } from './metal-tables.js';
import { generateMSL } from './wgsl.js';

const FUNCTION_CACHE_LIMIT = 128;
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
    return { handle: this.source(msl, entryPoint), usesBufferSizes };
  }

  /** The function of one Metal source text. The driver's own small shaders come through here too. */
  source(msl, entryPoint) { return this.cache.get(msl) ?? this.compile(msl, entryPoint); }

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

/** Encodes compute passes. Passes that follow each other share one native encoder. */
class MetalComputeEncoder {
  constructor(queue, images) {
    this.queue = queue;
    this.images = images;
    this.state = new BoundState();
    this.tables = new StageTables(queue.stream, STAGE.compute);
    this.pipeline = null;
    this.boundPipeline = null;
  }

  begin() {
    this.state.clear();
    this.pipeline = null;
  }

  /** Forget native state, because the encoder that held it is gone. */
  reset() {
    this.boundPipeline = null;
    this.tables.reset();
  }

  prepare() {
    const { pipeline, state, queue: { stream, serial } } = this;
    const { layout } = pipeline;
    for (let i = 0; i < layout.groupCount; i++) {
      const group = state.groups[i];
      if (!group) continue;
      for (const view of group.views) {
        // A clear ends the compute encoder in the middle of the pass.
        if (view.texture.missing) this.images.ensureView(view);
        view.texture.use = serial;
      }
      for (const buffer of group.buffers) buffer.use = serial;
      for (const buffer of group.written) {
        buffer.version++;
        buffer.gpuWrite = serial;
      }
    }
    if (stream.open(OP.COMPUTE)) this.reset();
    if (pipeline !== this.boundPipeline) {
      stream.one(OP.COMPUTE_PIPELINE, pipeline.handle);
      this.boundPipeline = pipeline;
    }
    this.tables.apply(layout, state, pipeline.usesBufferSizes);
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
