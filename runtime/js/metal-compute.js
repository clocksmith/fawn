// Compute pipelines and compute pass encoding.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { STAGE } from './metal-bindings.js';
import { OP, OPEN_WORDS } from './metal-stream.js';
import { DEPTH_RANGE_SLOT, StageTables } from './metal-tables.js';
import { BoundState } from './native-bound-state.js';
import { NativeJobs } from './native-jobs.js';
import { ShaderCache } from './native-shader-cache.js';
import { generateMSL } from './wgsl.js';

const LIMIT_WORDS = 3;
const JOB_WORDS = 2 + LIMIT_WORDS; // the function and the pipeline come first
const encoder = new TextEncoder();

/** Compiled shader functions by their Metal source. */
class MetalFunctions {
  constructor(native, queue) {
    this.native = native;
    this.device = queue.device;
    this.cache = new ShaderCache(native);
    this.jobs = new NativeJobs(native, queue); // by Metal source too
  }

  /** The Metal source of a stage. `sampleMask` is only for a fragment stage of a pipeline with a partial mask. */
  translate(stage, layout, sampleMask) {
    const slots = layout.slots[STAGE[stage.stage]];
    const slot = (group, binding) => slots.get(`${group}/${binding}`);
    const depthRangeSlot = stage.stage === 'fragment' ? DEPTH_RANGE_SLOT : undefined;
    return generateMSL(stage.module, stage, { slot, sampleMask, depthRangeSlot });
  }

  finish({ msl, entryPoint, usesBufferSizes, usesDepthRange }) {
    return { handle: this.source(msl, entryPoint), usesBufferSizes, usesDepthRange };
  }

  /** The function of one Metal source text. The driver's own small shaders come through here too. */
  source(msl, entryPoint) {
    const known = this.cache.get(msl);
    if (known) return known;
    const made = this.take(msl);
    if (made?.pipeline) this.native.release(made.pipeline);
    return made?.code ?? this.compile(msl, entryPoint);
  }

  compile(msl, entryPoint) {
    const { native } = this;
    const source = encoder.encode(msl), name = encoder.encode(entryPoint);
    const library = native.library(this.device, source, source.length, 0);
    if (!library) throw this.failure();
    const handle = native.function(library, name, name.length);
    native.release(library);
    if (!handle) throw this.failure();
    return this.cache.add(msl, handle);
  }

  /** Resolves when Metal has compiled a text on its own threads, `withPipeline` also its compute pipeline. */
  begin({ msl, entryPoint }, withPipeline) {
    if (this.cache.get(msl)) return Promise.resolve();
    return this.jobs.wait(msl, () => {
      const source = encoder.encode(msl), name = encoder.encode(entryPoint);
      return this.native.compute_later(this.device, source, source.length, name, name.length, withPipeline ? 1 : 0);
    });
  }

  /** What the open job for a text has made, or null when there is none. */
  take(msl) {
    const job = this.jobs.take(msl);
    if (!job) return null;
    const words = new Uint32Array(JOB_WORDS);
    if (this.native.job_result(job, words)) throw this.failure();
    return { code: this.cache.add(msl, words[0]), pipeline: words[1], limits: words.subarray(2) };
  }

  failure() { return new DriverError(DRIVER_ERROR.INTERNAL, this.native.error()); }
}

function createComputePipeline(functions, { layout, compute }, text = functions.translate(compute, layout)) {
  const { native, device } = functions;
  let made = functions.cache.get(text.msl) ? null : functions.take(text.msl);
  if (!made?.pipeline) {
    const limits = new Uint32Array(LIMIT_WORDS);
    made = { pipeline: native.compute_pipeline(device, functions.source(text.msl, text.entryPoint), limits), limits };
  }
  const { pipeline: handle, limits } = made;
  if (!handle) throw functions.failure();
  const { workgroupSize } = compute.reflection;
  const threads = workgroupSize[0] * workgroupSize[1] * workgroupSize[2];
  if (threads > limits[0]) {
    native.release(handle);
    throw new DriverError(DRIVER_ERROR.INTERNAL, `Metal runs at most ${limits[0]} invocations of this shader per workgroup, not ${threads}`);
  }
  return { handle, layout, usesBufferSizes: text.usesBufferSizes, workgroupSize };
}

async function createComputePipelineLater(functions, descriptor) {
  const text = functions.translate(descriptor.compute, descriptor.layout);
  await functions.begin(text, true);
  return createComputePipeline(functions, descriptor, text);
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

export { JOB_WORDS, MetalComputeEncoder, MetalFunctions, createComputePipeline, createComputePipelineLater };
