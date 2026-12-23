// The Vulkan driver behind DRIVER.md. The frontend has already validated everything that arrives here.
import { COMMAND, DRIVER_ERROR, DriverError, commandLength } from './driver-contract.js';
import { VulkanBindings } from './vulkan-bindings.js';
import { VulkanBuffers } from './vulkan-buffers.js';
import { VulkanComputeRecorder, createComputePipeline } from './vulkan-compute.js';
import { ACCESS, STAGE } from './vulkan-constants.js';
import { VulkanQueue } from './vulkan-queue.js';

const COMMAND_NAMES = Object.freeze(Object.fromEntries(Object.entries(COMMAND).map(([name, code]) => [code, name])));

function unsupported(what) {
  return new DriverError(DRIVER_ERROR.UNSUPPORTED, `The Vulkan driver does not support ${what} yet`);
}

class VulkanDriver {
  constructor(native, adapter, { onLost }) {
    this.name = 'vulkan';
    this.traits = Object.freeze({ timestampPeriod: adapter.timestampPeriod, checksIndirectDispatch: false, checksIndirectDraw: false });
    this.queue = new VulkanQueue(native, adapter, onLost);
    this.buffers = new VulkanBuffers(this.queue);
    this.bindings = new VulkanBindings(this.queue);
    this.compute = new VulkanComputeRecorder(this);
  }

  // === Buffers ===

  createBuffer(descriptor) { return this.buffers.create(descriptor); }
  destroyBuffer(buffer) { this.buffers.destroy(buffer); }
  mapBuffer(buffer) { return this.buffers.map(buffer); }
  readMapped(buffer, offset, target) { this.buffers.readMapped(buffer, offset, target); }
  writeMapped(buffer, offset, source) { this.buffers.writeMapped(buffer, offset, source); }
  unmapBuffer() {} // writes reach the device with the next submission
  writeBuffer(buffer, offset, bytes) { this.buffers.write(buffer, offset, bytes); }

  // === Textures and samplers ===

  createTexture() { throw unsupported('textures'); }
  destroyTexture() {}
  createTextureView() { throw unsupported('texture views'); }
  releaseTextureView() {}
  createSampler() { throw unsupported('samplers'); }
  releaseSampler() {}
  writeTexture() { throw unsupported('textures'); }

  // === Bindings and pipelines ===

  createBindGroupLayout(descriptor) { return this.bindings.createBindGroupLayout(descriptor); }
  releaseBindGroupLayout(layout) { this.bindings.releaseBindGroupLayout(layout); }
  createPipelineLayout(descriptor) { return this.bindings.createPipelineLayout(descriptor); }
  releasePipelineLayout(layout) { this.bindings.releasePipelineLayout(layout); }
  createBindGroup(descriptor) { return this.bindings.createBindGroup(descriptor); }
  releaseBindGroup(group) { this.bindings.releaseBindGroup(group); }
  createComputePipeline(descriptor) { return createComputePipeline(this.queue.objects, descriptor); }
  releaseComputePipeline(pipeline) { this.queue.retire(pipeline.slot); }
  createRenderPipeline() { throw unsupported('render pipelines'); }
  releaseRenderPipeline(pipeline) { this.queue.retire(pipeline.slot); }

  // === Queries ===

  createQuerySet() { throw unsupported('query sets'); }
  destroyQuerySet() {}

  // === Queue ===

  submit(commandBuffers) {
    const { queue } = this, { stream } = queue, { length } = stream;
    try {
      for (const { commands } of commandBuffers) this.record(commands);
    } catch (error) {
      stream.length = length; // none of this submission is recorded
      queue.tracker.recover();
      this.buffers.settleZeroing(false);
      throw error;
    }
    this.buffers.settleZeroing(true);
    queue.flush();
  }

  record(commands) {
    const { compute, queue: { stream } } = this;
    for (let i = 0; i < commands.length;) {
      switch (commands[i]) {
        case COMMAND.CLEAR_BUFFER:
          this.writeWithCopy(commands[i + 1], commands[i + 2], commands[i + 3]);
          stream.fill(commands[i + 1].slot, commands[i + 2], commands[i + 3], 0);
          i += 4;
          break;
        case COMMAND.COPY_BUFFER_TO_BUFFER:
          this.copyBuffers(commands[i + 1], commands[i + 3], commands[i + 4], commands[i + 5]);
          stream.copyBuffer(commands[i + 1].slot, commands[i + 2], commands[i + 3].slot, commands[i + 4], commands[i + 5]);
          i += 6;
          break;
        case COMMAND.BEGIN_COMPUTE_PASS:
          if (commands[i + 1].timestampWrites) throw unsupported('timestamps');
          compute.begin();
          i += 2;
          break;
        case COMMAND.END_COMPUTE_PASS: i += 1; break;
        case COMMAND.SET_COMPUTE_PIPELINE: compute.state.pipeline = commands[i + 1]; i += 2; break;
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

  copyBuffers(source, target, offset, length) {
    const { buffers, queue: { serial, tracker } } = this;
    if (source.needsZero) buffers.zero(source);
    if (target.needsZero) buffers.overwrite(target, offset, length);
    tracker.copy(source, target);
    source.use = serial;
    target.use = serial;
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

  prepareGroup({ reads, writes }) {
    for (let i = 0; i < reads.length; i++) if (reads[i].needsZero) this.buffers.zero(reads[i]);
    for (let i = 0; i < writes.length; i++) if (writes[i].needsZero) this.buffers.zero(writes[i]);
  }

  onSubmittedWorkDone() { return this.queue.wait(this.queue.stream.length ? this.queue.serial : this.queue.submitted); }
  close() { return this.queue.close(); }
  diagnostics() { return { ...this.queue.counters, submitted: this.queue.submitted, retired: this.queue.retired.length - this.queue.retiredStart }; }
}

export { VulkanDriver };
