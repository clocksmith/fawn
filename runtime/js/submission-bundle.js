// Submissions that reach the driver together.
//
// A driver call, and the start and end of a recording on the GPU, cost more than a small dispatch. So while the queue
// is busy, a few submissions share one recording. It is handed over when it is full or has waited, when something needs
// it, and when the turn of the program ends. Checks, errors and order are those of each submit().
//
// A driver ends a recording that runs for seconds, and a program may have split its work for that reason. So the time
// that finished work took can make a recording smaller.
import { DriverError } from './driver-contract.js';

const FIRST_ITEMS = 8; // dispatches and draws in a recording while no work has finished yet
const RECORDING_MS = 50; // what one recording may take
const FORGET = 0.5; // how much of a longer time per item one look can take back
const HOLD_MS = 0.1; // a submission that finds the open recording older than this ends it
const LATE_MS = 4; // a program that computes for this long after its submissions should not hold them
const APART = 64; // submissions that go one by one once it did
const FREED_BYTES = 16 << 20; // memory that waits for an open recording to be freed

/** The dispatches and draws of command buffers. */
function itemsOf(commandBuffers) {
  let items = 0;
  for (const buffer of commandBuffers) items += buffer.items ?? 1;
  return items;
}

class SubmissionBundle {
  /** `most` is how many dispatches and draws go together at best on this driver. */
  constructor(queue, most) {
    this.queue = queue;
    this.most = most;
    this.items = 0; // submitted and not handed over
    this.freedBytes = 0;
    this.startedAt = 0; // of the open recording: its first and its last submission
    this.addedAt = 0;
    this.apart = 0;
    this.sent = []; // { serial, items, at }, oldest first
    this.finishedAt = 0;
    this.itemMs = 0; // zero until work has finished
    this.isTurnWatched = false;
    this.endTurn = () => this.leaveTurn();
  }

  /** How many items may go together now. */
  get allowance() {
    return Math.min(this.most, this.itemMs === 0 ? FIRST_ITEMS : Math.floor(RECORDING_MS / this.itemMs));
  }

  /** A submission with this many dispatches and draws has been recorded. Hand it over, or let it wait for more. */
  add(items) {
    const { queue } = this;
    if (queue.stream.length === 0) return; // it recorded nothing
    const now = performance.now();
    if (this.items === 0) this.startedAt = now;
    this.addedAt = now;
    this.items += Math.max(1, items); // copies are work too
    const isIdle = queue.isIdle(queue.submitted);
    this.learn(now);
    if (!this.isTurnWatched) queueMicrotask(this.endTurn);
    this.isTurnWatched = true;
    if (this.apart > 0) this.apart--;
    else if (!isIdle && this.items < this.allowance && now - this.startedAt < HOLD_MS) return;
    queue.flush();
  }

  leaveTurn() {
    this.isTurnWatched = false;
    if (this.apart > 0 && this.isLate(performance.now())) this.apart = APART; // it still does
    this.handOver();
  }

  isLate(now) { return now - this.addedAt >= LATE_MS; }

  /** Hand over what is submitted. No submit() is there to throw, so the queue reports what the driver refuses. */
  handOver() {
    if (this.items === 0) return;
    try {
      this.queue.flush();
    } catch (error) {
      if (!(error instanceof DriverError)) throw error;
      this.clear();
      this.queue.refuse(error);
    }
  }

  /** The program is done with an object of this size. An open recording may keep its memory, but not a lot of it. */
  free(bytes) {
    if (this.items === 0) return;
    this.freedBytes += bytes;
    if (this.freedBytes >= FREED_BYTES) this.handOver();
  }

  /** The queue calls these when the driver has taken the open recording under this number, and when it is gone. */
  taken(serial) {
    const now = performance.now();
    // The queue ran dry while the program computed, and this could have run.
    if (this.items > 0 && this.isLate(now) && this.queue.isIdle(serial - 1)) this.apart = APART;
    this.sent.push({ serial, items: this.items, at: now });
    this.clear();
  }

  clear() {
    this.items = 0;
    this.freedBytes = 0;
  }

  /** Take the time per item from what has finished since the last look. */
  learn(now = performance.now()) {
    const { sent, queue: { completed } } = this;
    let count = 0, items = 0;
    while (count < sent.length && sent[count].serial <= completed) items += sent[count++].items;
    if (count === 0) return;
    // It began when the driver got it, or when the work before it ended.
    const ms = now - Math.max(sent[0].at, this.finishedAt);
    if (items > 0) this.itemMs = Math.max(ms / items, this.itemMs * FORGET, Number.EPSILON);
    this.finishedAt = now;
    sent.splice(0, count);
  }
}

export { SubmissionBundle, itemsOf };
