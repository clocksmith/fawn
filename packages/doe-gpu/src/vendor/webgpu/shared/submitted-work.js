// Waiting for work that was submitted to a queue, without holding up the program.

const SHORT_WAIT_MS = 0.2; // Watching for the end of short work costs less than a turn of the event loop.
const EVERY_TURN_MS = 50; // After this, look once per millisecond: the result comes about 2 % later, the processor is free.
const WATCH_MS = 100; // With a provider that wakes the program, look this often: for a deadline or a cancelled wait.

// Browsers have no setImmediate.
const nextTurn = () => new Promise(resolve => { (globalThis.setImmediate ?? setTimeout)(resolve); });
const nextMillisecond = () => new Promise(resolve => { setTimeout(resolve, 1); });

// The waits that sleep until the provider wakes them, in the order they began: they also end in that order.
let sleeping = [];
// Runs while a wait sleeps. It also keeps the program alive, which the provider's wake-up does not.
let watch = null;

/** Look at every sleeping wait, in order. The provider calls this when submitted work has ended. */
function wakeSubmittedWork() {
  const waits = sleeping;
  sleeping = [];
  for (const wait of waits) {
    try {
      if (wait.isCancelled()) wait.resolve(false);
      else if (wait.hasEnded()) wait.resolve(true);
      else sleeping.push(wait);
    } catch (error) {
      wait.reject(error);
    }
  }
  if (sleeping.length === 0 && watch !== null) {
    clearInterval(watch);
    watch = null;
  }
}

class SubmittedWork {
  /**
   * The work submitted to `queue` so far. `hasEnded` asks the provider once, never blocks, and throws on failure.
   * `isWoken`: the provider calls wakeSubmittedWork() when it has ended.
   */
  constructor(queue, hasEnded, isWoken = false) {
    this.queue = queue;
    this.serial = queue._submittedSerial;
    this.hasEnded = hasEnded;
    this.isWoken = isWoken;
  }

  poll() {
    if (!this.hasEnded()) return false;
    if (this.queue._completedSerial < this.serial) this.queue._completedSerial = this.serial;
    return true;
  }

  /**
   * Lets the program run between polls. Resolves to false when `isCancelled` ends the wait early.
   * With `isMapped`, wait for that instead: it may come before all the work has ended.
   */
  async done(isCancelled, isMapped = null) {
    const hasEnded = () => {
      const isWorkDone = this.poll();
      return isMapped === null ? isWorkDone : isMapped();
    };
    if (this.isWoken) {
      if (hasEnded()) return true;
      watch ??= setInterval(wakeSubmittedWork, WATCH_MS);
      return new Promise((resolve, reject) => { sleeping.push({ hasEnded, isCancelled, resolve, reject }); });
    }
    const start = performance.now();
    while (!hasEnded()) {
      await (performance.now() - start < EVERY_TURN_MS ? nextTurn() : nextMillisecond());
      if (isCancelled()) return false;
    }
    return true;
  }

  /**
   * Call `map` when the work has ended: before this returns if it ends within SHORT_WAIT_MS, else in a later turn.
   * Then the result is a promise, which resolves to false when `isCancelled` stopped the map before it began.
   * `reserve` runs before this returns: until the map ends, no other work may use the buffer. It returns the function
   * that asks the provider whether the buffer is mapped, for which later work need not have ended.
   */
  thenMap(map, isCancelled, reserve) {
    const end = performance.now() + SHORT_WAIT_MS;
    let isDone = this.poll();
    while (!isDone && performance.now() < end) isDone = this.poll();
    if (isDone) return map();
    return this.done(isCancelled, reserve()).then(ended => (ended && !isCancelled() ? map() : false));
  }
}

export { SubmittedWork, nextTurn, wakeSubmittedWork };
