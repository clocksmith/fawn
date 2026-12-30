// The D3D12 driver behind DRIVER.md. The frontend has already validated everything that arrives here.
import { createBindGroup, createBindGroupLayout, createPipelineLayout, releaseBindGroup } from './d3d12-bindings.js';
import { D3D12Buffers } from './d3d12-buffers.js';
import { D3D12ComputeEncoder, computeStages, createComputePipeline } from './d3d12-compute-pass.js';
import { D3D12Copies } from './d3d12-copies.js';
import { DescriptorPool, HEAP_TYPE } from './d3d12-descriptors.js';
import { D3D12Images } from './d3d12-images.js';
import { D3D12IndirectArguments } from './d3d12-indirect.js';
import { D3D12Queries } from './d3d12-queries.js';
import { D3D12Queue, HEAP, RESOURCE_FLAG } from './d3d12-queue.js';
import { D3D12RenderEncoder } from './d3d12-render-pass.js';
import { createRenderPipeline, renderStages } from './d3d12-render-pipeline.js';
import { D3D12Shaders } from './d3d12-shaders.js';
import { ResourceStates, STATE } from './d3d12-states.js';
import { ListState } from './d3d12-tables.js';
import { NativeDriver } from './native-driver.js';

const BUFFER_USAGE = Object.freeze({ MAP_READ: 0x1, MAP_WRITE: 0x2, VERTEX: 0x20, STORAGE: 0x80 });
const BUFFER_ALIGNMENT = 256; // constant views cover whole steps of this
const VERTEX_MARGIN = 2048; // vertex views cover whole strides, see `vertexViewSize`
const LARGEST_WITH_MARGIN = 2 ** 31 - VERTEX_MARGIN;
const NANOSECONDS = 1e9;

function heapOf(usage) {
  if (usage & BUFFER_USAGE.MAP_READ) return HEAP.READBACK;
  // getMappedRange() copies what the buffer holds, so memory for writing is read as well.
  return usage & BUFFER_USAGE.MAP_WRITE ? HEAP.CACHED : HEAP.DEFAULT;
}

class D3D12Driver extends NativeDriver {
  constructor(native, device, { onLost, features, compiler, shaderStore }) {
    super('d3d12', native, device);
    this.queue = new D3D12Queue(native, device, onLost);
    this.states = new ResourceStates(this.queue.stream);
    this.queue.onSent = () => this.states.nextList();
    this.list = new ListState(this.queue, this.states);
    this.pools = { views: new DescriptorPool(this.queue, HEAP_TYPE.VIEW), samplers: new DescriptorPool(this.queue, HEAP_TYPE.SAMPLER) };
    this.shaders = new D3D12Shaders(native, this.queue, compiler, shaderStore);
    this.buffers = new D3D12Buffers(this.queue, this.states);
    this.images = new D3D12Images(this.queue, this.states, this.buffers);
    this.copies = new D3D12Copies(this.queue, this.states, this.images);
    this.queries = new D3D12Queries(this.queue, this.states, this.buffers);
    this.indirect = new D3D12IndirectArguments(this.queue, this.states);
    this.compute = new D3D12ComputeEncoder(this);
    this.render = new D3D12RenderEncoder(this);
    const frequency = native.timestamp_frequency(this.queue.handle);
    if (!frequency) throw this.queue.nativeError();
    this.traits = Object.freeze({
      timestampPeriod: NANOSECONDS / frequency,
      checksIndirectDispatch: false, // too many workgroups are undefined behavior
      checksIndirectDraw: features.has('indirect-first-instance'), // D3D12 itself guards index and vertex reads
    });
  }

  recorders() { return [this.images, this.queries, this.states, this.list, this.buffers]; }

  // === Buffers ===

  createBuffer({ size, usage }) {
    const heap = heapOf(usage), margin = usage & BUFFER_USAGE.VERTEX && size <= LARGEST_WITH_MARGIN ? VERTEX_MARGIN : 0;
    const bytes = Math.max(BUFFER_ALIGNMENT, Math.ceil((size + margin) / BUFFER_ALIGNMENT) * BUFFER_ALIGNMENT);
    const handle = this.queue.allocate(bytes, heap, usage & BUFFER_USAGE.STORAGE ? RESOURCE_FLAG.UNORDERED_ACCESS : RESOURCE_FLAG.NONE);
    return { ...this.buffers.wrap(handle, bytes, heap !== HEAP.DEFAULT), size, usage, use: 0, gpuWrite: 0, version: 0 };
  }

  mapBuffer(buffer) {
    this.buffers.fill(buffer);
    return super.mapBuffer(buffer);
  }

  writeMapped(buffer, offset, source) {
    if (!source.length) return;
    this.buffers.overwrite(buffer, offset, source.length);
    this.queue.write(buffer.handle, offset, source);
  }

  writeBuffer(buffer, offset, bytes) {
    const { queue } = this;
    if (!bytes.length) return;
    if (buffer.isFixed && queue.isIdle(buffer.use)) { // the processor sees this memory
      this.buffers.overwrite(buffer, offset, bytes.length);
      queue.write(buffer.handle, offset, bytes);
      queue.counters.directWrites++;
      return;
    }
    const staged = queue.stage(bytes);
    this.buffers.overwrite(buffer, offset, bytes.length);
    this.states.useBuffer(buffer, STATE.COPY_TARGET);
    this.states.flush();
    queue.stream.copyBuffer(staged.handle, staged.offset, buffer.handle, offset, bytes.length);
    this.touch(buffer, true);
    queue.counters.stagedWrites++;
    queue.limitStaging();
  }

  // === Bindings and pipelines ===

  releaseSampler() {} // descriptors belong to bind groups

  createBindGroupLayout(descriptor) { return createBindGroupLayout(descriptor); }
  createPipelineLayout(descriptor) { return createPipelineLayout(this.shaders, descriptor); }
  createBindGroup(descriptor) { return createBindGroup(this.queue, this.pools, descriptor); }
  releaseBindGroup(group) { releaseBindGroup(this.pools, group); }
  createComputePipeline(descriptor) { return createComputePipeline(this, descriptor, this.shaders.get(computeStages(descriptor))); }
  createComputePipelineAsync(descriptor) {
    return this.shaders.getLater(computeStages(descriptor), (codes) => createComputePipeline(this, descriptor, codes));
  }

  releaseComputePipeline(pipeline) { this.queue.retire(pipeline.handle); }
  createRenderPipeline(descriptor) { return createRenderPipeline(this, descriptor, this.shaders.get(renderStages(descriptor))); }
  createRenderPipelineAsync(descriptor) {
    return this.shaders.getLater(renderStages(descriptor), (codes) => createRenderPipeline(this, descriptor, codes));
  }

  releaseRenderPipeline(pipeline) { this.queue.retire(pipeline.handle); }
  destroyQuerySet(querySet) { this.queries.destroy(querySet); }

  // === Commands ===

  /** Every use of a buffer comes through here, so this is where a new one gets its zeros. Commands that name several
   *  resources call `fill` for all of them first. */
  touch(buffer, isWritten) {
    this.buffers.fill(buffer);
    super.touch(buffer, isWritten);
  }

  clearBuffer(buffer, offset, size) {
    this.buffers.overwrite(buffer, offset, size);
    this.touch(buffer, true);
    this.buffers.clear(buffer, offset, size);
  }

  copyBuffer(source, sourceOffset, target, targetOffset, size) {
    this.touch(source, false);
    this.buffers.overwrite(target, targetOffset, size);
    this.touch(target, true);
    this.states.useBuffer(source, STATE.COPY_SOURCE);
    this.states.useBuffer(target, STATE.COPY_TARGET);
    this.states.flush();
    this.queue.stream.copyBuffer(source.handle, sourceOffset, target.handle, targetOffset, size);
  }

  /** Zero what a bind group is about to use for the first time. Records commands, so it comes before any state is named. */
  fillGroup({ bufferUses, viewUses }) {
    for (const { buffer } of bufferUses) this.buffers.fill(buffer);
    for (const { view } of viewUses) {
      if (view.texture.missing) this.images.ensureView(view);
      view.texture.use = this.queue.serial;
    }
  }

  /** Name the state of everything in a bind group. */
  useGroup({ bufferUses, viewUses }) {
    for (const { buffer, state } of bufferUses) {
      this.touch(buffer, state === STATE.UNORDERED_ACCESS);
      this.states.useBuffer(buffer, state);
    }
    for (const { view, state } of viewUses) this.states.useTexture(view.texture, state, view.range);
  }
}

export { D3D12Driver };
