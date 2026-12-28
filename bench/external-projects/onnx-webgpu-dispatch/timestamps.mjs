// Portable pass timestamps only. Each measured step gets its own set. The
// application submits all its work before we issue a single readback batch.
const CAPACITY = 2048;
const STRIDE = CAPACITY * BigUint64Array.BYTES_PER_ELEMENT;

export function allocate(device) {
  const querySet = device.createQuerySet({ type: 'timestamp', count: CAPACITY });
  return {
    querySet, count: 0,
    pair() {
      if (this.count + 2 > CAPACITY) throw new Error('timestamp capacity exceeded');
      return { querySet, beginningOfPassWriteIndex: this.count++, endOfPassWriteIndex: this.count++ };
    },
  };
}

export async function resolveAll(device, steps) {
  const size = STRIDE * steps.length;
  const target = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const host = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  try {
    const encoder = device.createCommandEncoder();
    for (const [i, { clock }] of steps.entries()) {
      if (!clock.count) throw new Error('no timestamp writes');
      encoder.resolveQuerySet(clock.querySet, 0, clock.count, target, i * STRIDE);
    }
    encoder.copyBufferToBuffer(target, 0, host, 0, size);
    device.queue.submit([encoder.finish()]);
    await host.mapAsync(GPUMapMode.READ);
    const bytes = host.getMappedRange();
    for (const [i, step] of steps.entries()) {
      const values = new BigUint64Array(bytes, i * STRIDE, step.clock.count);
      step.gpu = summarize(step.events, values);
      step.ticksNs = Array.from(values, String);
    }
    host.unmap();
  } finally {
    host.destroy();
    target.destroy();
    for (const { clock } of steps) clock.querySet.destroy();
  }
}

// Vulkan can overlap adjacent passes. Keep the signed residual and the
// overlapping intervals visible. Equal timestamps can also reflect rounding.
export function summarize(events, ticks) {
  if (!events.length || ticks.some(t => t === 0n)) throw new Error('missing GPU timestamps');
  const origin = ticks[events[0].first];
  const byShader = new Map();
  const totals = { dispatch: 0, clear: 0, copy: 0 };
  let end = 0, gaps = 0, overlap = 0, zeroDurations = 0;
  for (const event of events) {
    const start = Number(ticks[event.first] - origin), stop = Number(ticks[event.last] - origin);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop) || stop < start)
      throw new Error('invalid GPU time interval');
    event.startNs = start;
    event.durationNs = stop - start;
    if (!event.durationNs) zeroDurations++;
    gaps += Math.max(0, start - end);
    overlap += Math.max(0, end - start);
    end = stop;
    totals[event.kind] += event.durationNs;
    if (event.kind === 'dispatch') {
      const entry = byShader.get(event.label) ?? { label: event.label, calls: 0, ns: 0 };
      entry.calls++;
      entry.ns += event.durationNs;
      byShader.set(event.label, entry);
    }
  }
  if (end <= 0 || !totals.dispatch) throw new Error('GPU timestamps have no usable span');
  return { originNs: origin.toString(), spanNs: end, totalsNs: totals, byShader: [...byShader.values()],
    residualNs: end - totals.dispatch - totals.clear - totals.copy, gapsNs: gaps, overlapNs: overlap, zeroDurations };
}
