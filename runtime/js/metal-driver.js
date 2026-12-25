// The Metal driver behind DRIVER.md. The frontend has already validated everything that arrives here.
import { createBindGroup, createBindGroupLayout, createPipelineLayout } from './metal-bindings.js';
import { MetalComputeEncoder, MetalFunctions, createComputePipeline, createComputePipelineLater } from './metal-compute.js';
import { MetalCopies } from './metal-copies.js';
import { MetalHostCopies } from './metal-host-copies.js';
import { MetalImages } from './metal-images.js';
import { MetalQueries } from './metal-queries.js';
import { MetalQueue } from './metal-queue.js';
import { MetalRenderEncoder } from './metal-render.js';
import { createRenderPipeline, createRenderPipelineLater } from './metal-render-pipeline.js';
import { NativeDriver } from './native-driver.js';

const BUFFER_ALIGNMENT = 16; // a uniform binding may be read in whole 16-byte rows
const TRAITS = Object.freeze({
  timestampPeriod: 1, // one Apple GPU tick is one nanosecond
  checksIndirectDispatch: false,
  checksIndirectDraw: true, // see metal-draw-guard.js
});

class MetalDriver extends NativeDriver {
  constructor(native, device, { onLost, features }) {
    super('metal', native, device);
    this.traits = TRAITS;
    this.queue = new MetalQueue(native, device, onLost);
    this.functions = new MetalFunctions(native, this.queue);
    this.images = new MetalImages(native, device, this.queue);
    this.queries = new MetalQueries(native, device, this.queue);
    this.copies = new MetalCopies(this.queue, this.images);
    this.hostCopies = new MetalHostCopies(this.queue);
    this.compute = new MetalComputeEncoder(this.queue, this.images, this.queries);
    this.render = new MetalRenderEncoder(this, { allowsFirstInstance: features.has('indirect-first-instance') });
  }

  // === Buffers ===

  createBuffer({ size, usage }) {
    // Shared memory. Metal hands out new buffers filled with zeros.
    const bytes = Math.max(BUFFER_ALIGNMENT, Math.ceil(size / BUFFER_ALIGNMENT) * BUFFER_ALIGNMENT);
    return { handle: this.queue.buffer(bytes), size, usage, use: 0, gpuWrite: 0, version: 0 };
  }

  writeMapped(buffer, offset, source) {
    this.queue.write(buffer.handle, offset, source);
    buffer.version++;
  }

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

  releaseSampler(sampler) { this.queue.retire(sampler.handle); }

  // === Bindings and pipelines ===

  createBindGroupLayout(descriptor) { return createBindGroupLayout(descriptor); }
  createPipelineLayout(descriptor) { return createPipelineLayout(descriptor); }
  createBindGroup(descriptor) { return createBindGroup(descriptor); }

  createComputePipeline(descriptor) { return createComputePipeline(this.functions, descriptor); }
  createComputePipelineAsync(descriptor) { return createComputePipelineLater(this.functions, descriptor); }

  releaseComputePipeline(pipeline) { this.queue.retire(pipeline.handle); }

  createRenderPipeline(descriptor) { return createRenderPipeline(this, descriptor); }
  createRenderPipelineAsync(descriptor) { return createRenderPipelineLater(this, descriptor); }

  releaseRenderPipeline(pipeline) {
    this.queue.retire(pipeline.handle);
    if (pipeline.depthState) this.queue.retire(pipeline.depthState);
  }

  // === Queries ===

  destroyQuerySet(querySet) { this.queue.retire(querySet.handle); }

  // === Commands ===

  clearBuffer(buffer, offset, size) {
    this.touch(buffer, true);
    this.queue.stream.fillBuffer(buffer.handle, offset, size, 0);
  }

  recorders() { return [this.hostCopies, ...super.recorders()]; }

  copyBuffer(source, sourceOffset, target, targetOffset, size) {
    if (this.hostCopies.add(source, sourceOffset, target, targetOffset, size)) return;
    this.touch(source, false);
    this.touch(target, true);
    this.queue.stream.copyBuffer(source.handle, sourceOffset, target.handle, targetOffset, size);
  }
}

export { MetalDriver };
