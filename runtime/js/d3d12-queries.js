// Occlusion and timestamp query sets. Each has a native heap, and a buffer with its results that starts at zero.
//
// Results move from the heap to the buffer once per submission or before a resolve. So a query that was never written
// reads as zero, which the heap itself does not promise.
import { QUERY, QUERY_HEAP } from './d3d12-formats.js';
import { STATE } from './d3d12-states.js';
import { OP } from './d3d12-stream.js';

const QUERY_BYTES = 8;

class D3D12Queries {
  constructor(queue, states, buffers) {
    this.queue = queue;
    this.states = states;
    this.buffers = buffers;
    this.pending = []; // { set, index } of results that are still in the heap
  }

  create({ type, count }) {
    const { native, device } = this.queue;
    const handle = native.query_heap(device, QUERY_HEAP[type], count);
    if (!handle) throw this.queue.nativeError();
    try {
      return { handle, type: QUERY[type], results: this.buffers.createInternal(count * QUERY_BYTES) };
    } catch (error) {
      native.release(handle);
      throw error;
    }
  }

  destroy({ handle, results }) {
    this.queue.retire(handle);
    this.queue.retire(results.handle);
  }

  beginRecording() {}
  endRecording() {}
  rollBack() { this.pending.length = 0; }

  /** Compute passes get these at their start. D3D12 writes a timestamp anywhere in a list, so nothing is prepared. */
  passSamples(writes) { return writes; }

  timestamp(set, index) {
    if (index < 0) return;
    this.queue.stream.record(OP.END_QUERY, set.handle, set.type, index);
    this.pending.push({ set, index });
  }

  begin(set, index) { this.queue.stream.record(OP.BEGIN_QUERY, set.handle, set.type, index); }

  end(set, index) {
    this.queue.stream.record(OP.END_QUERY, set.handle, set.type, index);
    this.pending.push({ set, index });
  }

  /** Move finished results to their buffers. Must run outside a render pass. */
  collect() {
    const { pending, queue: { stream }, states } = this;
    if (!pending.length) return;
    for (const { set } of pending) this.buffers.fill(set.results);
    for (const { set } of pending) states.useBuffer(set.results, STATE.COPY_TARGET);
    states.flush();
    for (let i = 0, count; i < pending.length; i += count) {
      const { set, index } = pending[i];
      for (count = 1; pending[i + count]?.set === set && pending[i + count].index === index + count;) count++;
      stream.record(OP.RESOLVE_QUERIES, set.handle, set.type, index, count, set.results.handle, index * QUERY_BYTES, 0);
    }
    pending.length = 0;
  }

  resolve(set, first, count, target, offset) {
    this.collect();
    this.buffers.fill(set.results);
    this.states.useBuffer(set.results, STATE.COPY_SOURCE);
    this.states.useBuffer(target, STATE.COPY_TARGET);
    this.states.flush();
    this.queue.stream.copyBuffer(set.results.handle, first * QUERY_BYTES, target.handle, offset, count * QUERY_BYTES);
  }
}

export { D3D12Queries, QUERY_BYTES };
