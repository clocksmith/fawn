// Checks draws on the GPU, when only the GPU knows their arguments or indices.
//
// Metal does not check vertex fetches, index reads or indirect arguments. A small compute step before the render pass
// copies the arguments, scans the indices the draw will use, and sets the count to zero if anything is out of range.
import { INDEX_BYTES } from './metal-index-ranges.js';
import { NO_STAGE, OP } from './metal-stream.js';

const NO_LIMIT = 0xffffffff;
const TWO_32 = 2 ** 32;
const SCAN_THREADS = 64, INDICES_PER_THREAD = 64;
const ONE_THREAD = Object.freeze([1, 1, 1]), SCAN_GROUP = Object.freeze([SCAN_THREADS, 1, 1]);
const STATE_BYTES = 48, SCAN_ARGUMENTS_OFFSET = 32;
const DRAW_WORDS = 5;
const SLOT = Object.freeze({ draw: 0, state: 1, source: 2 });

const SHARED_SOURCE = `#include <metal_stdlib>
using namespace metal;
struct Draw { uint is_indexed, is_wide, has_restarts, allows_first_instance, index_limit, vertex_limit, instance_limit, needs_scan; };
struct State { uint arguments[5]; atomic_uint low, high; uint unused; uint scan_groups[3]; };
`;
// Index count, instance count, first index, base vertex, first instance. Or vertex count, instance count, first vertex,
// first instance.
const CHECK_SOURCE = `${SHARED_SOURCE}
kernel void doe_check(constant Draw &draw [[buffer(${SLOT.draw})]], device State &state [[buffer(${SLOT.state})]],
                      device const uint *source [[buffer(${SLOT.source})]]) {
    const uint words = draw.is_indexed ? 5 : 4;
    for (uint i = 0; i < 5; i++) state.arguments[i] = i < words ? source[i] : 0;
    const ulong count = source[0], instances = source[1], first = source[2], first_instance = source[words - 1];
    const uint limit = draw.is_indexed ? draw.index_limit : draw.vertex_limit;
    const bool is_inside = (limit == ${NO_LIMIT}u || first + count <= limit) &&
        (draw.instance_limit == ${NO_LIMIT}u || first_instance + instances <= draw.instance_limit) &&
        (draw.allows_first_instance || first_instance == 0);
    if (!is_inside) state.arguments[0] = 0;
    atomic_store_explicit(&state.low, ${NO_LIMIT}u, memory_order_relaxed);
    atomic_store_explicit(&state.high, 0, memory_order_relaxed);
    const uint scanned = is_inside && instances && draw.needs_scan ? source[0] : 0;
    state.scan_groups[0] = scanned / ${SCAN_THREADS * INDICES_PER_THREAD} + (scanned % ${SCAN_THREADS * INDICES_PER_THREAD} ? 1 : 0);
    state.scan_groups[1] = state.scan_groups[2] = 1;
}
`;
const SCAN_SOURCE = `${SHARED_SOURCE}
kernel void doe_scan(constant Draw &draw [[buffer(${SLOT.draw})]], device State &state [[buffer(${SLOT.state})]],
                     device const ushort *source [[buffer(${SLOT.source})]], uint thread_index [[thread_position_in_grid]]) {
    const uint count = state.arguments[0], first = state.arguments[2];
    const uint restart = draw.is_wide ? 0xffffffffu : 0xffffu;
    uint low = ${NO_LIMIT}u, high = 0;
    for (uint i = 0; i < ${INDICES_PER_THREAD}; i++) {
        const uint at = thread_index * ${INDICES_PER_THREAD} + i;
        if (at >= count) break;
        const uint index = draw.is_wide ? reinterpret_cast<device const uint *>(source)[first + at] : source[first + at];
        if (draw.has_restarts && index == restart) continue;
        low = min(low, index);
        high = max(high, index);
    }
    if (low > high) return;
    atomic_fetch_min_explicit(&state.low, low, memory_order_relaxed);
    atomic_fetch_max_explicit(&state.high, high, memory_order_relaxed);
}
`;
const FINISH_SOURCE = `${SHARED_SOURCE}
kernel void doe_finish(constant Draw &draw [[buffer(${SLOT.draw})]], device State &state [[buffer(${SLOT.state})]]) {
    const uint low = atomic_load_explicit(&state.low, memory_order_relaxed), high = atomic_load_explicit(&state.high, memory_order_relaxed);
    const long base = as_type<int>(state.arguments[3]);
    if (low <= high && (base + low < 0 || base + high >= long(draw.vertex_limit))) state.arguments[0] = 0;
}
`;

/** How many elements the bound buffers can serve at each rate. */
function fetchLimits(fetches, vertexBuffers) {
  let vertices = NO_LIMIT, instances = NO_LIMIT;
  for (const { buffer, stride, end, isPerInstance } of fetches) {
    const { size } = vertexBuffers[buffer];
    const count = size < end ? 0 : stride ? Math.floor((size - end) / stride) + 1 : NO_LIMIT;
    if (isPerInstance) instances = Math.min(instances, count);
    else vertices = Math.min(vertices, count);
  }
  return { vertices, instances };
}

class MetalDrawGuard {
  constructor({ native, device, queue, functions }, { allowsFirstInstance }) {
    this.native = native;
    this.device = device;
    this.queue = queue;
    this.functions = functions;
    this.allowsFirstInstance = allowsFirstInstance;
    this.pipelines = null;
    this.draw = new Uint32Array(8);
  }

  /** Built when first needed, because most programs never do. */
  build() {
    const pipeline = (source, name) => {
      const handle = this.native.compute_pipeline(this.device, this.functions.source(source, name), new Uint32Array(3));
      if (!handle) throw this.queue.nativeError();
      return handle;
    };
    this.pipelines = { check: pipeline(CHECK_SOURCE, 'doe_check'), scan: pipeline(SCAN_SOURCE, 'doe_scan'), finish: pipeline(FINISH_SOURCE, 'doe_finish') };
  }

  /** True when an indirect draw can use the app's arguments as they are. */
  isAlwaysSafe({ fetches }) { return this.allowsFirstInstance && fetches.length === 0; }

  /**
   * Record the checks for one draw, and return where its checked arguments will be. `index` is null for a draw without
   * indices.
   */
  check(pipeline, vertexBuffers, index, handle, offset, allowsFirstInstance = this.allowsFirstInstance) {
    if (!this.pipelines) this.build();
    const { queue: { stream }, draw, pipelines } = this;
    const { vertices, instances } = fetchLimits(pipeline.fetches, vertexBuffers);
    const needsScan = index !== null && vertices !== NO_LIMIT;
    draw[0] = index ? 1 : 0;
    draw[1] = index?.format === 'uint32' ? 1 : 0;
    draw[2] = pipeline.isStrip ? 1 : 0;
    draw[3] = allowsFirstInstance ? 1 : 0;
    draw[4] = index ? Math.floor(index.size / INDEX_BYTES[index.format]) : 0;
    draw[5] = vertices;
    draw[6] = instances;
    draw[7] = needsScan ? 1 : 0;
    const state = this.queue.reserve(STATE_BYTES);
    stream.open(OP.COMPUTE);
    stream.bytes(OP.COMPUTE_BYTES, NO_STAGE, SLOT.draw, draw, draw.length);
    this.bind(SLOT.state, state.handle, state.offset);
    this.bind(SLOT.source, handle, offset);
    stream.one(OP.COMPUTE_PIPELINE, pipelines.check);
    stream.dispatch(1, 1, 1, ONE_THREAD);
    if (needsScan) {
      this.bind(SLOT.source, index.buffer.handle, index.offset);
      stream.one(OP.COMPUTE_PIPELINE, pipelines.scan);
      stream.dispatchIndirect(state.handle, state.offset + SCAN_ARGUMENTS_OFFSET, SCAN_GROUP);
      stream.one(OP.COMPUTE_PIPELINE, pipelines.finish);
      stream.dispatch(1, 1, 1, ONE_THREAD);
    }
    return state;
  }

  /** The same for a direct draw, whose indices the GPU may still be writing. */
  checkDirect(pipeline, vertexBuffers, index, count, instances, firstIndex, baseVertex, firstInstance) {
    const words = new Uint32Array(DRAW_WORDS);
    words.set([count, instances, firstIndex, baseVertex, firstInstance]);
    const { handle, offset } = this.queue.stage(new Uint8Array(words.buffer));
    return this.check(pipeline, vertexBuffers, index, handle, offset, true); // direct draws can always start anywhere
  }

  bind(slot, handle, offset) { this.queue.stream.record(OP.COMPUTE_BUFFERS, slot, 1, handle, offset % TWO_32, offset / TWO_32); }
}

export { MetalDrawGuard, NO_LIMIT, fetchLimits };
