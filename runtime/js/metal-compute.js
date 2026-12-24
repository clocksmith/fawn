// Compute pipelines and compute pass encoding.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { STAGE } from './metal-bindings.js';
import { OP, OPEN_WORDS } from './metal-stream.js';
import { DEPTH_RANGE_SLOT, StageTables } from './metal-tables.js';
import { BoundState } from './native-bound-state.js';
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

  /** `sampleMask` is only for a fragment stage of a pipeline with a partial mask. */
  get(stage, layout, sampleMask) {
    const slots = layout.slots[STAGE[stage.stage]];
    const slot = (group, binding) => slots.get(`${group}/${binding}`);
    const depthRangeSlot = stage.stage === 'fragment' ? DEPTH_RANGE_SLOT : undefined;
    const { msl, entryPoint, usesBufferSizes, usesDepthRange } = generateMSL(stage.module, stage, { slot, sampleMask, depthRangeSlot });
    return { handle: this.source(msl, entryPoint), usesBufferSizes, usesDepthRange };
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

const NOT_OPENED = -1;

/** Encodes compute passes. Passes that follow each other share one native encoder. */
class MetalComputeEncoder {
  constructor(queue, images, queries) {
    this.queue = queue;
    this.images = images;
    this.queries = queries;
    this.state = new BoundState();
    this.tables = new StageTables(queue.stream, STAGE.compute);
    this.pipeline = null;
    this.boundPipeline = null;
  }

  begin(samples) {
    this.state.clear();
    this.pipeline = null;
    this.samples = samples.counters ? samples : null;
    this.firstEncoder = this.lastEncoder = NOT_OPENED;
    if (this.samples) this.queue.stream.end(); // a timed pass shares no encoder
  }

  open() {
    const { stream } = this.queue;
    if (!stream.open(OP.COMPUTE)) return;
    this.reset();
    this.lastEncoder = stream.length - OPEN_WORDS;
    if (this.firstEncoder === NOT_OPENED) this.firstEncoder = this.lastEncoder;
  }

  end() {
    if (!this.samples) return; // the next pass may share the encoder
    if (this.firstEncoder === NOT_OPENED) {
      this.queries.sampleEmptyPass(this.samples);
      return;
    }
    const { counters, first, last } = this.samples, { stream } = this.queue;
    stream.sampleEncoder(this.firstEncoder, counters, first, null);
    stream.sampleEncoder(this.lastEncoder, counters, null, last);
    stream.end();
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
    this.open();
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
