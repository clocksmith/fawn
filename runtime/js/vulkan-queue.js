// Submission order, completion and delayed release for the one Vulkan queue of a device.
//
// All work is numbered. `submitted` is the last number handed to Vulkan, and work being recorded has the next one.
// The device's timeline semaphore counts the same numbers. An object whose last use is at or below `completed` is idle.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { ProcessHold } from './native-jobs.js';
import { SubmissionBundle } from './submission-bundle.js';
import { KIND, RESULT } from './vulkan-constants.js';
import { VulkanMemory } from './vulkan-memory.js';
import { VulkanObjects } from './vulkan-objects.js';
import { VulkanStaging } from './vulkan-staging.js';
import { VulkanStream } from './vulkan-stream.js';
import { VulkanTracker } from './vulkan-tracker.js';

const STAGED_LIMIT_BYTES = 32 << 20; // submit early rather than hold more staging memory than this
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

class VulkanQueue {
  constructor(native, adapter, onLost) {
    this.native = native;
    this.onLost = onLost;
    this.objects = new VulkanObjects(native);
    this.memory = new VulkanMemory(this.objects, adapter);
    this.stream = new VulkanStream();
    this.tracker = new VulkanTracker(this.stream);
    this.submitted = 0;
    this.completed = 0;
    this.lost = null;
    this.refused = null; // why nothing is submitted any more
    this.waiters = [];
    this.retired = []; // oldest first, from `retiredStart`
    this.retiredStart = 0;
    this.commandBuffers = []; // { slot, serial }, oldest first
    this.counters = { submissions: 0, directWrites: 0, stagedWrites: 0, stagingChunks: 0 };
    this.staging = new VulkanStaging(this);
    this.bundle = new SubmissionBundle(this, BUNDLE_ITEMS);
    this.commandPool = this.objects.create(KIND.COMMAND_POOL, Uint32Array.of(adapter.queueFamily));
    this.hold = new ProcessHold(native);
    this.jobs = null; // the driver's NativeJobs
    this.isClosed = false;
    // A completion signal can still be in the event loop when the transport closes.
    native.on_wake(() => {
      if (this.isClosed) return;
      this.jobs?.settle();
      this.settle();
    });
    if (!openQueues.size) process.on('exit', waitForOpenQueues);
    openQueues.add(this);
  }

  /** The number of the work being recorded now. */
  get serial() { return this.submitted + 1; }

  isIdle(serial) {
    if (serial <= this.completed) return true;
    if (serial > this.submitted) return false;
    this.poll();
    return serial <= this.completed;
  }

  poll() {
    const completed = this.native.completed();
    if (completed < 0) this.lose();
    else this.completed = completed;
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

  // === Submission ===

  /** Queue writes call this after recording, so that a long run of them cannot pile up. */
  limitStaging() {
    if (this.staging.recordedBytes > STAGED_LIMIT_BYTES) this.flush();
  }

  /** Hand everything recorded so far to Vulkan. */
  flush() {
    const { stream } = this;
    if (!stream.length) return;
    if (this.refused) throw this.refused;
    this.tracker.finish();
    const commandBuffer = this.nextCommandBuffer();
    const result = this.native.submit(commandBuffer.slot, this.serial, stream.words, stream.length);
    stream.length = 0;
    this.staging.recordedBytes = 0;
    if (result !== RESULT.SUCCESS) {
      this.commandBuffers.unshift(commandBuffer);
      this.bundle.clear();
      this.fail(result);
    }
    this.commandBuffers.push(commandBuffer);
    this.hasSubmitted(commandBuffer);
  }

  /** Run a compiled command buffer after everything recorded so far. It begins and ends with a full barrier. */
  submitRecording(commandBuffer) {
    if (this.lost ?? this.refused) throw this.lost ?? this.refused;
    this.flush();
    const result = this.native.submit_recorded(commandBuffer.slot, this.serial);
    if (result !== RESULT.SUCCESS) this.fail(result);
    this.tracker.begin();
    this.hasSubmitted(commandBuffer);
  }

  fail(result) {
    const error = this.objects.failure(result);
    if (result === RESULT.DEVICE_LOST) this.lose();
    else this.refuse(error);
    throw error;
  }

  /**
   * The driver could not record or submit the application's commands. They are gone, so later results would be wrong:
   * nothing more is submitted and the device is lost. Accepted work still ends. A mistake of the application is only
   * an error.
   */
  refuse(error) {
    if (error.code !== DRIVER_ERROR.OUT_OF_MEMORY && error.code !== DRIVER_ERROR.INTERNAL) return;
    this.bundle.handOver(); // what came before still runs
    if (this.lost || this.refused) return;
    this.refused = new DriverError(DRIVER_ERROR.DEVICE_LOST, `a submission could not run: ${error.message}`);
    this.onLost(this.refused.message, error);
  }

  hasSubmitted(commandBuffer) {
    this.submitted++;
    commandBuffer.serial = this.submitted;
    this.counters.submissions++;
    this.bundle.taken(this.submitted);
    this.collect();
  }

  nextCommandBuffer() {
    if (this.commandBuffers.length && this.isIdle(this.commandBuffers[0].serial)) return this.commandBuffers.shift();
    return { slot: this.objects.create(KIND.COMMAND_BUFFER, Uint32Array.of(this.commandPool)), serial: 0 };
  }

  // === Completion ===

  /** Resolves when work `serial` has completed. Rejects when the device is lost or the work cannot be submitted. */
  wait(serial) {
    try {
      if (serial > this.submitted) this.flush();
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.refused) return Promise.reject(this.refused);
    // A failed submission leaves its number on the objects it touched, but no such work exists.
    return this.reach(Math.min(serial, this.submitted));
  }

  /** Resolves when submitted work `serial` has completed. */
  reach(serial) {
    if (serial > this.completed && !this.lost && !this.waiters.length) this.native.wait(serial, SHORT_WAIT_NS);
    this.settle();
    if (this.lost) return Promise.reject(this.lost);
    if (serial <= this.completed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.waiters.push({ serial, resolve, reject });
      // Equal numbers keep their order, because sort is stable.
      this.waiters.sort((a, b) => a.serial - b.serial);
      if (this.waiters.length === 1) this.hold.add(1);
      this.native.arm(this.waiters[0].serial);
    });
  }

  /** Block until the submitted work has completed. Only a workaround may need this. */
  finish(limitNs = FINISH_LIMIT_NS) {
    this.bundle.handOver();
    if (!this.lost && !this.isIdle(this.submitted) && !this.lost) this.native.wait(this.submitted, limitNs);
  }

  /** Take in what the GPU has finished: waiting promises and retired objects. */
  settle() {
    if (!this.lost && this.completed < this.submitted) this.poll();
    this.bundle.learn();
    const { waiters } = this;
    let count = 0;
    while (count < waiters.length && (this.lost || waiters[count].serial <= this.completed)) {
      const { resolve, reject } = waiters[count++];
      if (this.lost) reject(this.lost);
      else resolve();
    }
    if (count) {
      waiters.splice(0, count);
      if (waiters.length) this.native.arm(waiters[0].serial);
      else this.hold.add(-1);
    }
    this.collect();
  }

  lose() {
    if (this.lost) return;
    this.lost = new DriverError(DRIVER_ERROR.DEVICE_LOST, 'Vulkan: the device was lost');
    this.onLost(this.lost.message);
  }

  /** Close the native side when the GPU is done: at once if it already is, so that destroy() leaves nothing open. */
  async close() {
    let failure = null;
    try {
      if (!this.refused) this.flush();
    } catch (error) {
      failure = error; // earlier work still runs
    }
    try {
      if (!this.lost && !this.isIdle(this.submitted)) await this.reach(this.submitted);
      this.settle(); // answer every wait and free what is left
    } catch (error) {
      failure ??= error;
    } finally {
      this.isClosed = true;
      openQueues.delete(this);
      if (!openQueues.size) process.off('exit', waitForOpenQueues);
      this.jobs?.close();
      this.native.close();
    }
    if (failure !== null && !this.lost) throw failure;
  }
}

export { VulkanQueue };
