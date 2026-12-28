// Vulkan's one queue of a device: command buffers, delayed release, and waiting for the GPU.
//
// The device's timeline semaphore counts the numbers that SubmissionQueue gives to the work.
import { KIND, RESULT } from './vulkan-constants.js';
import { SubmissionQueue } from './submission-queue.js';
import { VulkanMemory } from './vulkan-memory.js';
import { VulkanObjects } from './vulkan-objects.js';
import { VulkanStaging } from './vulkan-staging.js';
import { VulkanStream } from './vulkan-stream.js';
import { VulkanTracker } from './vulkan-tracker.js';

const COMPACT_AFTER = 1024;
const BUNDLE_ITEMS = 16; // applications on Intel's driver gain nothing from more
// Most readbacks finish within this time, and handing the wait to the other thread costs about as much.
const SHORT_WAIT_NS = 50_000;
const FINISH_LIMIT_NS = 10e9;
const EXIT_WAIT_MS = 2000;

// The process takes the driver's threads and libraries down when it ends, also under work that still runs.
// Nothing can be awaited by then, and process.exit() runs no addon cleanup.
const openQueues = new Set();
function waitForOpenQueues() {
  const deadline = performance.now() + EXIT_WAIT_MS;
  for (const queue of openQueues) {
    queue.finish(Math.max(0, deadline - performance.now()) * 1e6);
    queue.native.stop_jobs();
  }
}

class VulkanQueue extends SubmissionQueue {
  constructor(native, adapter, onLost) {
    super(native, new VulkanStream(), { name: 'Vulkan', bundleItems: BUNDLE_ITEMS, onLost });
    this.objects = new VulkanObjects(native);
    this.memory = new VulkanMemory(this.objects, adapter);
    this.tracker = new VulkanTracker(this.stream);
    this.retired = []; // oldest first, from `retiredStart`
    this.retiredStart = 0;
    this.commandBuffers = []; // { slot, serial }, oldest first
    this.staging = new VulkanStaging(this);
    this.commandPool = this.objects.create(KIND.COMMAND_POOL, Uint32Array.of(adapter.queueFamily));
    if (!openQueues.size) process.on('exit', waitForOpenQueues);
    openQueues.add(this);
  }

  // === Delayed release ===

  /** Destroy an object, and free its memory, once everything recorded so far has completed. */
  retire(slot, slice = null) { this.retireLater(slot, slice, null); }

  /** Hand a descriptor set back to its layout at that time. */
  retireSet(slot, layout) { this.retireLater(slot, null, layout); }

  retireLater(slot, slice, layout) {
    const serial = this.stream.length ? this.serial : this.submitted;
    if (serial <= this.completed) this.release(slot, slice, layout);
    else this.retired.push({ serial, slot, slice, layout });
  }

  release(slot, slice, layout) {
    if (layout) {
      layout.recycle(slot);
      return;
    }
    this.objects.destroy(slot);
    if (slice) this.memory.release(slice);
  }

  collect() {
    const { retired, completed } = this;
    let i = this.retiredStart;
    for (; i < retired.length && retired[i].serial <= completed; i++) {
      const { slot, slice, layout } = retired[i];
      retired[i] = null;
      this.release(slot, slice, layout);
    }
    this.retiredStart = i;
    if (i === retired.length) {
      retired.length = 0;
      this.retiredStart = 0;
    } else if (i > COMPACT_AFTER && i * 2 > retired.length) {
      retired.splice(0, i);
      this.retiredStart = 0;
    }
    this.staging.collect();
    this.objects.sweep();
  }

  recycle() { this.collect(); }

  // === Submission ===

  send() {
    this.tracker.finish();
    const { stream } = this, commandBuffer = this.nextCommandBuffer();
    const result = this.native.submit(commandBuffer.slot, this.serial, stream.words, stream.length);
    if (result !== RESULT.SUCCESS) {
      this.commandBuffers.unshift(commandBuffer);
      return this.objects.failure(result);
    }
    commandBuffer.serial = this.serial;
    this.commandBuffers.push(commandBuffer);
    return null;
  }

  /** Run a compiled command buffer after everything recorded so far. It begins and ends with a full barrier. */
  submitRecording(commandBuffer) {
    if (this.lost ?? this.refused) throw this.lost ?? this.refused;
    this.flush();
    const result = this.native.submit_recorded(commandBuffer.slot, this.serial);
    if (result !== RESULT.SUCCESS) this.fail(this.objects.failure(result));
    this.tracker.begin();
    commandBuffer.serial = this.serial;
    this.hasSubmitted();
  }

  nextCommandBuffer() {
    if (this.commandBuffers.length && this.isIdle(this.commandBuffers[0].serial)) return this.commandBuffers.shift();
    return { slot: this.objects.create(KIND.COMMAND_BUFFER, Uint32Array.of(this.commandPool)), serial: 0 };
  }

  // === Completion ===

  poll() {
    if (this.lost || this.completed === this.submitted) return;
    const completed = this.native.completed();
    if (completed < 0) this.lose('the device was lost');
    else this.completed = completed;
  }

  watch(serial) {
    // A timed vkWaitSemaphores can block JavaScript for milliseconds. Check the counter here
    // and let the waiter thread handle work that outlasts the deadline.
    for (const until = performance.now() + SHORT_WAIT_NS / 1e6; serial > this.completed && !this.lost && performance.now() < until;) this.poll();
  }

  /** Block until the submitted work has completed. Only a workaround may need this. */
  finish(limitNs = FINISH_LIMIT_NS) {
    this.bundle.handOver();
    if (!this.isIdle(this.submitted) && !this.lost) this.native.wait(this.submitted, limitNs);
  }

  closeNative() {
    openQueues.delete(this);
    if (!openQueues.size) process.off('exit', waitForOpenQueues);
    super.closeNative();
  }
}

export { VulkanQueue };
