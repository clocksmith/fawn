// Waiting for work that was submitted to a queue, without holding up the program.

const SHORT_WAIT_MS = 0.2; // Watching for the end of short work costs less than a turn of the event loop.
const EVERY_TURN_MS = 50; // After this, look once per millisecond: the result comes about 2 % later, the processor is free.

// Browsers have no setImmediate.
const nextTurn = () => new Promise(resolve => { (globalThis.setImmediate ?? setTimeout)(resolve); });
const nextMillisecond = () => new Promise(resolve => { setTimeout(resolve, 1); });

class SubmittedWork {
  /** The work submitted to `queue` so far. `hasEnded` asks the provider once, never blocks, and throws on failure. */
  constructor(queue, hasEnded) {
    this.queue = queue;
    this.serial = queue._submittedSerial;
    this.hasEnded = hasEnded;
  }

  poll() {
    if (!this.hasEnded()) return false;
    if (this.queue._completedSerial < this.serial) this.queue._completedSerial = this.serial;
    return true;
  }

  /** Lets the program run between polls. Resolves to false when `isCancelled` ends the wait early. */
  async done(isCancelled) {
    const start = performance.now();
    while (!this.poll()) {
      await (performance.now() - start < EVERY_TURN_MS ? nextTurn() : nextMillisecond());
      if (isCancelled()) return false;
    }
    return true;
  }

  /**
   * Call `map` when the work has ended: before this returns if it ends within SHORT_WAIT_MS, else in a later turn.
   * Then the result is a promise, which resolves to false when `isCancelled` stopped the map before it began, and
   * `reserve` runs before this returns: until the map ends, no other work may use the buffer.
   */
  thenMap(map, isCancelled, reserve) {
    const end = performance.now() + SHORT_WAIT_MS;
    let isDone = this.poll();
    while (!isDone && performance.now() < end) isDone = this.poll();
    if (isDone) return map();
    reserve();
    return this.done(isCancelled).then(ended => (ended && !isCancelled() ? map() : false));
  }
}

export { SubmittedWork, nextTurn };
