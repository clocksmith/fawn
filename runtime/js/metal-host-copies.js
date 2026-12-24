// Copies between buffers that the GPU is not using. A copy in shared memory takes the processor microseconds, while a
// command buffer takes about a tenth of a millisecond to come back.
//
// The copies of a submission wait until all of it has been encoded, because one that fails must change nothing. They
// run just before its GPU work, which is still in order: a buffer that this work uses earlier in the submission is not
// idle, so its copy goes to the GPU too.
const LARGEST_COPY = 1 << 20; // bytes. Longer ones would hold up the app for longer than they save.

class MetalHostCopies {
  constructor(queue) {
    this.queue = queue;
    this.pending = []; // { source, sourceOffset, target, targetOffset, size }, in order
  }

  /** Take over a copy, or return false when it belongs on the GPU. */
  add(source, sourceOffset, target, targetOffset, size) {
    const { queue } = this;
    if (size > LARGEST_COPY || !queue.isIdle(source.use) || !queue.isIdle(target.use)) return false;
    target.version++;
    if (size) this.pending.push({ source: source.handle, sourceOffset, target: target.handle, targetOffset, size });
    return true;
  }

  /** While this is true, buffers may not hold what the commands encoded so far put there. */
  get isPending() { return this.pending.length !== 0; }

  beginRecording() {}

  endRecording() {
    const { native, counters } = this.queue;
    for (const { source, sourceOffset, target, targetOffset, size } of this.pending) {
      if (native.copy(source, sourceOffset, target, targetOffset, size)) throw this.queue.nativeError();
      counters.hostCopies++;
    }
    this.pending.length = 0;
  }

  rollBack() { this.pending.length = 0; }
}

export { MetalHostCopies };
