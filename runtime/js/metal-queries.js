// Occlusion and timestamp query sets. Every set keeps its results in an ordinary buffer, which starts at zero.
//
// Metal takes timestamps into counter buffers, and allows only 32 of them at a time. So passes sample into a shared
// pool, and the results are copied to their sets before anything can read them.
import { NO_SAMPLE, OPEN_WORDS, OP } from './metal-stream.js';

const QUERY_BYTES = 8;
const POOL_SAMPLES = 4096; // the most that one counter buffer holds
const SAMPLES_PER_PASS = 2;
const POOLS_PER_SUBMISSION = 4; // more timed passes than these hold use them again
const FILL_BYTES = 4;
const TWO_32 = 2 ** 32;
const NO_SAMPLES = Object.freeze({ counters: 0, first: NO_SAMPLE, last: NO_SAMPLE });

class MetalQueries {
  constructor(native, device, queue) {
    this.native = native;
    this.device = device;
    this.queue = queue;
    this.pool = null; // the counter buffer being filled: { handle, used, serial }
    this.pools = []; // earlier ones, oldest first
    this.pending = []; // { counters, sample, set, index } of passes whose times are not copied yet
    this.event = 0;
    this.eventValue = 0;
    this.scratch = 0;
  }

  create({ count }) { return { handle: this.queue.buffer(count * QUERY_BYTES) }; }

  beginRecording() {}
  endRecording() {}
  rollBack() { this.pending.length = 0; }

  nextPool() {
    const { pools, queue } = this;
    if (this.pool) pools.push(this.pool);
    if (pools.length && queue.isIdle(pools[0].serial)) {
      this.pool = pools.shift();
      this.pool.used = 0;
      return;
    }
    const first = pools.findIndex(({ serial }) => serial === queue.serial);
    if (first >= 0 && pools.length - first >= POOLS_PER_SUBMISSION) {
      this.collect();
      this.orderEncoders(); // the copy comes before new samples
      [this.pool] = pools.splice(first, 1);
      this.pool.used = 0;
      return;
    }
    const handle = this.native.counters(this.device, POOL_SAMPLES);
    this.event ||= this.native.event(this.device);
    this.scratch ||= this.queue.buffer(FILL_BYTES);
    if (!handle || !this.event) throw this.queue.nativeError();
    this.pool = { handle, used: 0, serial: 0 };
  }

  /** What a native encoder needs to sample at its start and end. */
  passSamples(writes) {
    if (!writes) return NO_SAMPLES;
    if (!this.pool || this.pool.used + SAMPLES_PER_PASS > POOL_SAMPLES) this.nextPool();
    const { pool } = this, { querySet: set, beginningOfPassWriteIndex: begin, endOfPassWriteIndex: end } = writes;
    // Both ends are always sampled. Metal can lose the end of an encoder whose start is not, when it follows another one.
    const take = (index) => {
      if (index >= 0) this.pending.push({ counters: pool.handle, sample: pool.used, set, index });
      return pool.used++;
    };
    pool.serial = this.queue.serial;
    return { counters: pool.handle, first: take(begin), last: take(end) };
  }

  /** Metal samples nothing in an encoder without work, so a timed pass that is empty fills a few bytes instead. */
  sampleEmptyPass({ counters, first, last }) {
    const { stream } = this.queue;
    stream.end();
    stream.open(OP.BLIT);
    stream.sampleEncoder(stream.length - OPEN_WORDS, counters, first, last);
    stream.fillBuffer(this.scratch, 0, FILL_BYTES, 0);
    stream.end();
  }

  /**
   * Later encoders start after the earlier ones have ended. Metal does not track counter buffers, so without this a copy
   * can run before the sample is written. An event that is not shared does not help.
   */
  orderEncoders() {
    const { stream } = this.queue;
    this.eventValue++;
    stream.end();
    for (const op of [OP.SIGNAL_EVENT, OP.WAIT_EVENT]) stream.record(op, this.event, this.eventValue % TWO_32, this.eventValue / TWO_32);
  }

  /** Copy the times of recorded passes to their sets. */
  collect() {
    const { pending, queue: { stream } } = this;
    if (!pending.length) return;
    this.orderEncoders(); // the samples are written before the copy
    stream.open(OP.BLIT);
    for (let i = 0, count; i < pending.length; i += count) {
      const { counters, sample, set, index } = pending[i];
      for (count = 1; i + count < pending.length; count++) {
        const next = pending[i + count];
        if (next.set !== set || next.index !== index + count || next.counters !== counters) break;
      }
      stream.record(OP.RESOLVE_COUNTERS, counters, sample, count, set.handle, index * QUERY_BYTES, 0);
    }
    pending.length = 0;
  }

  resolve(set, first, count, target, offset) {
    this.collect();
    this.queue.stream.copyBuffer(set.handle, first * QUERY_BYTES, target.handle, offset, count * QUERY_BYTES);
  }
}

export { MetalQueries, QUERY_BYTES };
