// The order in which maps and queue waits settle, and that neither holds up the program. For every host of the package.
import assert from 'node:assert/strict';

const LONG_MS = 60; // long enough to see the event loop turn

/** Ends by destroying `device`. Returns how many timer turns the program had during one map. */
async function checkPromiseOrder(device) {
  const module = device.createShaderModule({ code: `
    @group(0) @binding(0) var<storage, read_write> state: array<u32>;
    @group(0) @binding(1) var<uniform> rounds: u32;
    @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
      var x = state[id.x] | 1u;
      for (var i = 0u; i < rounds; i++) { x ^= x << 13u; x ^= x >> 17u; x ^= x << 5u; }
      state[id.x] = x;
    }` });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
  const state = device.createBuffer({ size: 1 << 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const rounds = device.createBuffer({ size: 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const read = device.createBuffer({ size: 1 << 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const bindGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: state } }, { binding: 1, resource: { buffer: rounds } }] });

  function submit(count, target = read) {
    device.queue.writeBuffer(rounds, 0, Uint32Array.of(count));
    const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(256);
    pass.end();
    encoder.copyBufferToBuffer(state, 0, target, 0, 1 << 16);
    device.queue.submit([encoder.finish()]);
  }

  let long = 1 << 14;
  for (let elapsed = 0; elapsed < LONG_MS && long < 2 ** 30; ) {
    long *= 2;
    const started = performance.now();
    submit(long);
    await device.queue.onSubmittedWorkDone();
    elapsed = performance.now() - started;
  }

  const order = [];
  const note = (name, promise) => promise.then(() => order.push(name), error => order.push(`${name}: ${error.name}`));
  const work = () => note('work', device.queue.onSubmittedWorkDone());

  for (const [name, count] of [['idle', 0], ['busy for a moment', 1], ['busy for long', long]]) {
    if (count) submit(count);
    await Promise.all([note('map', read.mapAsync(GPUMapMode.READ)), work()]);
    assert.deepEqual(order.splice(0), ['map', 'work'], `queue ${name}`);
    assert.equal(read.getMappedRange().byteLength, 1 << 16);
    read.unmap();
  }

  submit(long);
  let turns = 0;
  const ticker = setInterval(() => { turns++; }, 1);
  await read.mapAsync(GPUMapMode.READ);
  clearInterval(ticker);
  assert.ok(turns > 0, 'mapAsync held up the event loop');
  read.unmap();

  // A cancelled map must not map the buffer later, nor end the map that follows it.
  submit(long);
  const cancelled = note('cancelled', read.mapAsync(GPUMapMode.READ));
  assert.equal(read.mapState, 'pending');
  read.unmap();
  const second = note('second', read.mapAsync(GPUMapMode.READ));
  await Promise.all([cancelled, second]);
  assert.deepEqual(order.splice(0), ['cancelled: AbortError', 'second']);
  await new Promise(resolve => { setTimeout(resolve, 5); });
  assert.equal(read.mapState, 'mapped');
  assert.equal(read.getMappedRange().byteLength, 1 << 16);
  read.unmap();

  // The package must not hide a rejection that the program never handles.
  const unhandled = [], keep = error => { unhandled.push(error.name); };
  process.on('unhandledRejection', keep);
  submit(long);
  read.mapAsync(GPUMapMode.READ);
  read.unmap();
  await new Promise(resolve => { setTimeout(resolve, 5); });
  process.off('unhandledRejection', keep);
  assert.deepEqual(unhandled, ['AbortError']);

  const dropped = device.createBuffer({ size: 1 << 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  submit(long, dropped);
  const last = [note('last map', dropped.mapAsync(GPUMapMode.READ)), work()];
  device.destroy();
  last.push(note('work after destroy', device.queue.onSubmittedWorkDone()));
  await Promise.all(last);
  assert.deepEqual(order, ['last map: AbortError', 'work', 'work after destroy']);
  return turns;
}

export { checkPromiseOrder };
