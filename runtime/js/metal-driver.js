// The Metal driver behind DRIVER.md. The frontend has already validated everything that arrives here.
import { COMMAND, DRIVER_ERROR, DriverError, commandLength } from './driver-contract.js';
import { createBindGroup, createBindGroupLayout, createPipelineLayout } from './metal-bindings.js';
import { MetalCopies } from './metal-copies.js';
import { MetalImages } from './metal-images.js';
import { MetalComputeEncoder, MetalFunctions, createComputePipeline } from './metal-compute.js';
import { MetalQueue } from './metal-queue.js';
import { MetalRenderEncoder, QUERY_BYTES } from './metal-render.js';
import { createRenderPipeline } from './metal-render-pipeline.js';

const BUFFER_ALIGNMENT = 16; // a uniform binding may be read in whole 16-byte rows
const COMMAND_NAMES = Object.freeze(Object.fromEntries(Object.entries(COMMAND).map(([name, code]) => [code, name])));
const TRAITS = Object.freeze({
  timestampPeriod: 1, // one Apple GPU tick is one nanosecond
  checksIndirectDispatch: false,
  checksIndirectDraw: false,
});

function unsupported(what) {
  return new DriverError(DRIVER_ERROR.UNSUPPORTED, `The Metal driver does not support ${what} yet`);
}

class MetalDriver {
  constructor(native, device, { onLost }) {
    this.name = 'metal';
    this.traits = TRAITS;
    this.native = native;
    this.device = device;
    this.queue = new MetalQueue(native, device, onLost);
    this.functions = new MetalFunctions(native, device);
    this.images = new MetalImages(native, device, this.queue);
    this.copies = new MetalCopies(this.queue, this.images);
    this.compute = new MetalComputeEncoder(this.queue, this.images);
    this.render = new MetalRenderEncoder(this);
  }

  // === Buffers ===

  createBuffer({ size, usage }) {
    // Shared memory. Metal hands out new buffers filled with zeros.
    const bytes = Math.max(BUFFER_ALIGNMENT, Math.ceil(size / BUFFER_ALIGNMENT) * BUFFER_ALIGNMENT);
    return { handle: this.queue.buffer(bytes), size, usage, use: 0, gpuWrite: 0, version: 0 };
  }

  destroyBuffer(buffer) { this.queue.retire(buffer.handle); }

  mapBuffer(buffer) { return this.queue.wait(buffer.use); }

  readMapped(buffer, offset, target) {
    if (target.length && this.native.read(buffer.handle, offset, target, target.length)) {
      throw new DriverError(DRIVER_ERROR.INTERNAL, this.native.error());
    }
  }

  writeMapped(buffer, offset, source) {
    this.queue.write(buffer.handle, offset, source);
    buffer.version++;
  }

  unmapBuffer() {} // shared memory needs no flush

  writeBuffer(buffer, offset, bytes) {
    const { queue } = this;
    if (!bytes.length) return;
    if (queue.isIdle(buffer.use)) {
      queue.write(buffer.handle, offset, bytes);
      queue.counters.directWrites++;
    } else {
      const staged = queue.stage(bytes);
      queue.stream.copyBuffer(staged.handle, staged.offset, buffer.handle, offset, bytes.length);
      buffer.use = buffer.gpuWrite = queue.serial;
      queue.counters.stagedWrites++;
      queue.limitStaging();
    }
    buffer.version++;
  }

  // === Textures and samplers ===

  createTexture(descriptor) { return this.images.createTexture(descriptor); }
  destroyTexture(texture) { this.images.destroyTexture(texture); }
  createTextureView(texture, descriptor) { return this.images.createView(texture, descriptor); }
  releaseTextureView(view) { this.images.releaseView(view); }
  createSampler(descriptor) { return this.images.createSampler(descriptor); }
  releaseSampler(sampler) { this.queue.retire(sampler.handle); }

  writeTexture(destination, bytes, layout) {
    this.copies.write(destination, bytes, layout);
    this.queue.limitStaging();
  }

  // === Bindings and pipelines ===

  createBindGroupLayout(descriptor) { return createBindGroupLayout(descriptor); }
  releaseBindGroupLayout() {}
  createPipelineLayout(descriptor) { return createPipelineLayout(descriptor); }
  releasePipelineLayout() {}
  createBindGroup(descriptor) { return createBindGroup(descriptor); }
  releaseBindGroup() {}

  createComputePipeline(descriptor) {
    return createComputePipeline(this.native, this.device, this.functions, descriptor);
  }

  releaseComputePipeline(pipeline) { this.queue.retire(pipeline.handle); }

  createRenderPipeline(descriptor) { return createRenderPipeline(this, descriptor); }

  releaseRenderPipeline(pipeline) {
    this.queue.retire(pipeline.handle);
    if (pipeline.depthState) this.queue.retire(pipeline.depthState);
  }

  // === Queries ===

  createQuerySet({ type, count }) {
    if (type !== 'occlusion') throw unsupported('timestamp queries');
    return { handle: this.queue.buffer(count * QUERY_BYTES), use: 0 };
  }

  destroyQuerySet(querySet) { this.queue.retire(querySet.handle); }

  // === Queue ===

  submit(commandBuffers) {
    const { stream } = this.queue;
    const { length, encoder } = stream;
    this.images.beginRecording();
    try {
      for (const { commands } of commandBuffers) this.encode(commands);
      this.images.endRecording();
    } catch (error) {
      this.images.rollBack();
      stream.length = length; // none of this submission is recorded
      stream.encoder = encoder;
      this.compute.reset();
      throw error;
    }
    this.queue.flush();
  }

  encode(commands) {
    const { compute, queue, render } = this;
    let isRendering = false;
    for (let i = 0; i < commands.length;) {
      if (isRendering) {
        if (commands[i] === COMMAND.END_RENDER_PASS) {
          render.end();
          isRendering = false;
          i++;
        } else i = render.encode(commands, i);
        continue;
      }
      switch (commands[i]) {
        case COMMAND.CLEAR_BUFFER:
          this.touch(commands[i + 1], true);
          queue.stream.fillBuffer(commands[i + 1].handle, commands[i + 2], commands[i + 3], 0);
          i += 4;
          break;
        case COMMAND.COPY_BUFFER_TO_BUFFER:
          this.touch(commands[i + 1], false);
          this.touch(commands[i + 3], true);
          queue.stream.copyBuffer(commands[i + 1].handle, commands[i + 2], commands[i + 3].handle, commands[i + 4], commands[i + 5]);
          i += 6;
          break;
        case COMMAND.COPY_BUFFER_TO_TEXTURE:
        case COMMAND.COPY_TEXTURE_TO_BUFFER: {
          const isUpload = commands[i] === COMMAND.COPY_BUFFER_TO_TEXTURE, copy = commands[i + 1];
          this.touch(copy.buffer, !isUpload);
          this.copies.bufferTexture(isUpload, copy, copy.buffer.handle, copy.offset);
          i += 2;
          break;
        }
        case COMMAND.COPY_TEXTURE_TO_TEXTURE: this.copies.textureTexture(commands[i + 1]); i += 2; break;
        case COMMAND.RESOLVE_QUERY_SET: {
          const [, set, first, count, target, offset] = commands.slice(i, i + 6);
          set.use = queue.serial;
          this.touch(target, true);
          queue.stream.copyBuffer(set.handle, first * QUERY_BYTES, target.handle, offset, count * QUERY_BYTES);
          i += 6;
          break;
        }
        case COMMAND.BEGIN_RENDER_PASS:
          if (commands[i + 1].timestampWrites) throw unsupported('timestamps');
          render.begin(commands[i + 1]);
          isRendering = true;
          i += 2;
          break;
        case COMMAND.BEGIN_COMPUTE_PASS:
          if (commands[i + 1].timestampWrites) throw unsupported('timestamps');
          compute.begin();
          i += 2;
          break;
        case COMMAND.END_COMPUTE_PASS: i += 1; break; // the next pass may share the encoder
        case COMMAND.SET_COMPUTE_PIPELINE: compute.pipeline = commands[i + 1]; i += 2; break;
        case COMMAND.SET_BIND_GROUP:
          compute.state.setGroup(commands[i + 1], commands[i + 2], commands, i + 4, commands[i + 3]);
          i += 4 + commands[i + 3];
          break;
        case COMMAND.SET_IMMEDIATES: compute.state.setImmediates(commands[i + 1], commands[i + 2]); i += 3; break;
        case COMMAND.DISPATCH: compute.dispatch(commands[i + 1], commands[i + 2], commands[i + 3]); i += 4; break;
        case COMMAND.DISPATCH_INDIRECT: compute.dispatchIndirect(commands[i + 1], commands[i + 2]); i += 3; break;
        case COMMAND.PUSH_DEBUG_GROUP:
        case COMMAND.POP_DEBUG_GROUP:
        case COMMAND.INSERT_DEBUG_MARKER:
          i += commandLength(commands, i);
          break;
        default: throw unsupported(`the ${COMMAND_NAMES[commands[i]] ?? commands[i]} command`);
      }
    }
  }

  /** Record that the work being encoded uses a buffer. */
  touch(buffer, isWritten) {
    buffer.use = this.queue.serial;
    if (!isWritten) return;
    buffer.version++;
    buffer.gpuWrite = buffer.use;
  }

  onSubmittedWorkDone() { return this.queue.wait(this.queue.stream.length ? this.queue.serial : this.queue.submitted); }
  close() { return this.queue.close(); }
  diagnostics() { return { ...this.queue.counters, submitted: this.queue.submitted, retired: this.queue.retired.length }; }
}

export { MetalDriver };
