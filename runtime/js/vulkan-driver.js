// The Vulkan driver behind DRIVER.md. The frontend has already validated everything that arrives here.
import { COMMAND, DRIVER_ERROR, DriverError, commandLength } from './driver-contract.js';
import { itemsOf } from './submission-bundle.js';
import { VulkanBindings } from './vulkan-bindings.js';
import { VulkanBuffers } from './vulkan-buffers.js';
import { VulkanComputeRecorder } from './vulkan-compute.js';
import { ACCESS, STAGE } from './vulkan-constants.js';
import { VulkanCopies } from './vulkan-copies.js';
import { VulkanImages } from './vulkan-images.js';
import { VulkanPipelines } from './vulkan-pipelines.js';
import { VulkanQueries } from './vulkan-queries.js';
import { VulkanQueue } from './vulkan-queue.js';
import { VulkanRecording } from './vulkan-recording.js';
import { VulkanSamplers } from './vulkan-samplers.js';
import { VulkanRenderRecorder } from './vulkan-render.js';

const QUERY_BYTES = 8;
const COMMAND_NAMES = Object.freeze(Object.fromEntries(Object.entries(COMMAND).map(([name, code]) => [code, name])));

function unsupported(what) {
  return new DriverError(DRIVER_ERROR.UNSUPPORTED, `The Vulkan driver does not support ${what} yet`);
}

class VulkanDriver {
  constructor(native, adapter, { onLost, wgslTarget }) {
    this.name = 'vulkan';
    this.wgslTarget = wgslTarget;
    this.traits = Object.freeze({
      timestampPeriod: adapter.timestampPeriod,
      checksIndirectDispatch: false,
      checksIndirectDraw: false,
    });
    this.queue = new VulkanQueue(native, adapter, onLost);
    this.buffers = new VulkanBuffers(this.queue);
    this.bindings = new VulkanBindings(this.queue);
    this.images = new VulkanImages(this.queue, adapter);
    this.samplers = new VulkanSamplers(this.queue, adapter);
    const clampsDepth = ['depthClamp', 'depthClipEnable'].every(name => adapter.features.has(name));
    this.pipelines = new VulkanPipelines(this.queue, this.images.formats, clampsDepth);
    this.copies = new VulkanCopies(this);
    this.queries = new VulkanQueries(this.queue);
    this.compute = new VulkanComputeRecorder(this);
    this.render = new VulkanRenderRecorder(this);
  }

  // === Buffers ===

  createBuffer(descriptor) {
    return this.buffers.create(descriptor);
  }
  destroyBuffer(buffer) {
    this.buffers.destroy(buffer);
    this.queue.bundle.free(buffer.size);
  }
  createRange(size) {
    return this.queue.native.create_range(size);
  }
  releaseRange(range) {
    return this.queue.native.release_range(range);
  }
  mapBuffer(buffer) {
    return this.buffers.map(buffer);
  }
  readMapped(buffer, offset, target) {
    this.buffers.readMapped(buffer, offset, target);
  }
  writeMapped(buffer, offset, source) {
    this.buffers.writeMapped(buffer, offset, source);
  }
  unmapBuffer() {} // writes reach the device with the next submission
  writeBuffer(buffer, offset, bytes) {
    this.buffers.write(buffer, offset, bytes);
  }

  // === Textures and samplers ===

  createTexture(descriptor) {
    return this.images.createTexture(descriptor);
  }
  destroyTexture(texture) {
    this.images.destroyTexture(texture);
    this.queue.bundle.free(texture.slice.size);
  }
  createTextureView(texture, descriptor) {
    return this.images.createView(texture, descriptor);
  }
  releaseTextureView(view) {
    this.images.releaseView(view);
  }
  createSampler(descriptor) {
    return this.samplers.create(descriptor);
  }
  releaseSampler(sampler) {
    this.samplers.release(sampler);
  }

  writeTexture(destination, bytes, layout) {
    this.copies.write(destination, bytes, layout);
    this.queue.limitStaging();
  }

  // === Bindings and pipelines ===

  createBindGroupLayout(descriptor) {
    return this.bindings.createBindGroupLayout(descriptor);
  }
  releaseBindGroupLayout(layout) {
    this.bindings.releaseBindGroupLayout(layout);
  }
  createPipelineLayout(descriptor) {
    return this.bindings.createPipelineLayout(descriptor);
  }
  releasePipelineLayout(layout) {
    this.bindings.releasePipelineLayout(layout);
  }
  createBindGroup(descriptor) {
    return this.bindings.createBindGroup(descriptor);
  }
  releaseBindGroup(group) {
    this.bindings.releaseBindGroup(group);
  }
  createComputePipeline(descriptor) {
    return this.pipelines.createCompute(descriptor);
  }
  createComputePipelineAsync(descriptor) {
    return this.pipelines.createComputeLater(descriptor);
  }
  releaseComputePipeline(pipeline) {
    this.queue.retire(pipeline.slot);
  }
  createRenderPipeline(descriptor) {
    return this.pipelines.createRender(descriptor);
  }
  createRenderPipelineAsync(descriptor) {
    return this.pipelines.createRenderLater(descriptor);
  }
  releaseRenderPipeline(pipeline) {
    this.queue.retire(pipeline.slot);
  }

  // === Queries ===

  createQuerySet(descriptor) {
    return this.queries.create(descriptor);
  }
  destroyQuerySet(querySet) {
    this.queries.destroy(querySet);
  }

  // === Queue ===

  submit(commandBuffers) {
    const { queue } = this;
    const { stream } = queue;
    const { length } = stream;
    this.images.beginRecording();
    this.queries.beginRecording();
    try {
      for (const { commands } of commandBuffers) this.record(commands);
    } catch (error) {
      stream.length = length; // none of this submission is recorded
      queue.tracker.recover();
      this.buffers.settleZeroing(false);
      this.queries.endRecording(false);
      this.images.rollBack();
      queue.refuse(error);
      throw error;
    }
    this.buffers.settleZeroing(true);
    this.queries.endRecording(true);
    this.images.endRecording();
    queue.bundle.add(itemsOf(commandBuffers));
  }

  recordCommands(commandBuffers) {
    return new VulkanRecording(this, commandBuffers);
  }
  submitRecording(recording) {
    recording.submit();
  }
  releaseRecording(recording) {
    recording.release();
  }

  record(commands) {
    const {
      compute,
      copies,
      queries,
      render,
      queue: { stream },
    } = this;
    let timestampWrites = null; // of the open compute pass
    for (let i = 0; i < commands.length;) {
      switch (commands[i]) {
        case COMMAND.CLEAR_BUFFER:
          this.writeWithCopy(commands[i + 1], commands[i + 2], commands[i + 3]);
          stream.fill(commands[i + 1].slot, commands[i + 2], commands[i + 3], 0);
          i += 4;
          break;
        case COMMAND.COPY_BUFFER_TO_BUFFER:
          this.copyBuffers(commands[i + 1], commands[i + 3], commands[i + 4], commands[i + 5]);
          stream.copyBuffer(
            commands[i + 1].slot,
            commands[i + 2],
            commands[i + 3].slot,
            commands[i + 4],
            commands[i + 5]
          );
          i += 6;
          break;
        case COMMAND.COPY_BUFFER_TO_TEXTURE:
        case COMMAND.COPY_TEXTURE_TO_BUFFER:
          this.copyBufferTexture(commands[i] === COMMAND.COPY_BUFFER_TO_TEXTURE, commands[i + 1]);
          i += 2;
          break;
        case COMMAND.COPY_TEXTURE_TO_TEXTURE:
          copies.textureTexture(commands[i + 1]);
          i += 2;
          break;
        case COMMAND.RESOLVE_QUERY_SET:
          this.writeWithCopy(commands[i + 4], commands[i + 5], commands[i + 3] * QUERY_BYTES);
          queries.resolve(
            commands[i + 1],
            commands[i + 2],
            commands[i + 3],
            commands[i + 4],
            commands[i + 5]
          );
          i += 6;
          break;
        case COMMAND.BEGIN_RENDER_PASS:
          render.begin(commands[i + 1]);
          for (i += 2; commands[i] !== COMMAND.END_RENDER_PASS;) i = render.record(commands, i);
          render.end();
          i += 1;
          break;
        case COMMAND.BEGIN_COMPUTE_PASS:
          ({ timestampWrites } = commands[i + 1]);
          queries.beginPass(timestampWrites);
          compute.begin();
          i += 2;
          break;
        case COMMAND.END_COMPUTE_PASS:
          queries.endPass(timestampWrites);
          i += 1;
          break;
        case COMMAND.SET_COMPUTE_PIPELINE:
          compute.state.pipeline = commands[i + 1];
          i += 2;
          break;
        case COMMAND.SET_BIND_GROUP:
          compute.state.setGroup(commands[i + 1], commands[i + 2], commands, i + 4, commands[i + 3]);
          i += 4 + commands[i + 3];
          break;
        case COMMAND.SET_IMMEDIATES:
          compute.state.setImmediates(commands[i + 1], commands[i + 2]);
          i += 3;
          break;
        case COMMAND.DISPATCH:
          compute.dispatch(commands[i + 1], commands[i + 2], commands[i + 3]);
          i += 4;
          break;
        case COMMAND.DISPATCH_INDIRECT:
          compute.dispatchIndirect(commands[i + 1], commands[i + 2]);
          i += 3;
          break;
        case COMMAND.PUSH_DEBUG_GROUP:
        case COMMAND.POP_DEBUG_GROUP:
        case COMMAND.INSERT_DEBUG_MARKER:
          i += commandLength(commands, i);
          break;
        default:
          throw unsupported(`the ${COMMAND_NAMES[commands[i]] ?? commands[i]} command`);
      }
    }
  }

  copyBuffers(source, target, offset, length) {
    const {
      buffers,
      queue: { serial, tracker },
    } = this;
    if (source.needsZero) buffers.zero(source);
    if (target.needsZero) buffers.overwrite(target, offset, length);
    tracker.copy(source, target);
    source.use = serial;
    target.use = serial;
  }

  copyBufferTexture(isUpload, region) {
    const { buffer, offset, bytesPerRow, rowsPerImage } = region;
    if (buffer.needsZero) this.buffers.zero(buffer);
    this.copies.bufferTexture(isUpload, region, buffer, offset, bytesPerRow, rowsPerImage);
    buffer.use = this.queue.serial;
  }

  /** `length` bytes at `offset` are about to be written by a transfer command. */
  writeWithCopy(buffer, offset, length) {
    if (buffer.needsZero) this.buffers.overwrite(buffer, offset, length);
    this.queue.tracker.use(buffer, STAGE.TRANSFER, ACCESS.TRANSFER_WRITE);
    buffer.use = this.queue.serial;
  }

  /** Everything a dispatch or draw reads must hold defined contents before it is recorded. */
  prepareBuffer(buffer) {
    if (buffer.needsZero) this.buffers.zero(buffer);
  }

  prepareGroup({ reads, writes, views }) {
    for (let i = 0; i < reads.length; i++) if (reads[i].needsZero) this.buffers.zero(reads[i]);
    for (let i = 0; i < writes.length; i++) if (writes[i].needsZero) this.buffers.zero(writes[i]);
    for (let i = 0; i < views.length; i++) if (views[i].texture.missing) this.images.ensureView(views[i]);
  }

  onSubmittedWorkDone() {
    return this.queue.wait(this.queue.stream.length ? this.queue.serial : this.queue.submitted);
  }
  close() {
    return this.queue.close();
  }
  diagnostics() {
    return {
      ...this.queue.counters,
      submitted: this.queue.submitted,
      retired: this.queue.retired.length - this.queue.retiredStart,
    };
  }
}

export { VulkanDriver };
