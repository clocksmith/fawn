// Occlusion and timestamp query sets. Vulkan makes reading a query that never ran undefined, or wait for ever, so each
// set remembers which of its queries ran, and the others resolve to zero.
import { KIND, STAGE } from './vulkan-constants.js';
import { OP } from './vulkan-stream.js';

const QUERY_TYPE = Object.freeze({ occlusion: 0, timestamp: 2 });
const QUERY_BYTES = 8;

class VulkanQueries {
  constructor(queue) {
    this.queue = queue;
    this.journal = null; // queries that first ran in the submission being recorded: set, index
  }

  create({ type, count }) {
    return {
      slot: this.queue.objects.create(KIND.QUERY_POOL, Uint32Array.of(QUERY_TYPE[type], count)),
      hasRun: new Uint8Array(count),
    };
  }

  destroy(set) { this.queue.retire(set.slot); }

  beginRecording() { this.journal = []; }

  endRecording(isKept) {
    if (!isKept) for (let i = 0; i < this.journal.length; i += 2) this.journal[i].hasRun[this.journal[i + 1]] = 0;
    this.journal = null;
  }

  /** Must be recorded outside a render pass, before the query runs in it. */
  reset(set, index) {
    this.queue.stream.three(OP.RESET_QUERIES, set.slot, index, 1);
    if (set.hasRun[index]) return;
    this.journal.push(set, index);
    set.hasRun[index] = 1;
  }

  /** The first timestamp of a pass, and room for the last. */
  beginPass(writes) {
    if (!writes) return;
    const { querySet, beginningOfPassWriteIndex: first, endOfPassWriteIndex: last } = writes;
    if (last >= 0) this.reset(querySet, last);
    if (first < 0) return;
    this.reset(querySet, first);
    this.queue.stream.three(OP.TIMESTAMP, STAGE.TOP, querySet.slot, first);
  }

  endPass(writes) {
    if (writes && writes.endOfPassWriteIndex >= 0) {
      this.queue.stream.three(OP.TIMESTAMP, STAGE.BOTTOM, writes.querySet.slot, writes.endOfPassWriteIndex);
    }
  }

  /** Runs of queries that ran are copied, and the gaps are filled with zeros. The caller has tracked `target`. */
  resolve(set, first, count, target, offset) {
    const { stream } = this.queue, end = first + count;
    for (let from = first, to; from < end; from = to) {
      const hasRun = set.hasRun[from];
      for (to = from + 1; to < end && set.hasRun[to] === hasRun; to++);
      const at = offset + (from - first) * QUERY_BYTES;
      if (hasRun) stream.copyQueries(set.slot, from, to - from, target.slot, at);
      else stream.fill(target.slot, at, (to - from) * QUERY_BYTES, 0);
    }
  }
}

export { VulkanQueries };
