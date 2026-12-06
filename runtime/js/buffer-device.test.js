import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GPUValidationError, GPUInternalError, GPUOutOfMemoryError } from './device-errors.js';
import { createBufferDevice } from './buffer-device.js';
import { COPY_DST, COPY_SRC, MAP_READ, MAP_WRITE } from './buffer-core.js';

async function expectValidation(device, action) {
  device.pushErrorScope('validation');
  action();
  assert.ok(await device.popErrorScope() instanceof GPUValidationError);
}

function fixture() {
  const live = new Set();
  const batches = [];
  const device = createBufferDevice({
    allocate(length) { const b = new Uint8Array(length); live.add(b); return b; },
    release(b) { assert.ok(live.delete(b)); },
    write(b, offset, bytes) { b.set(bytes, offset); },
    read(b, offset, length) { return b.slice(offset, offset + length); },
    async copy(batch) {
      batches.push(batch);
      for (const { src, srcOffset, dst, dstOffset, length } of batch) {
        dst.set(src.subarray(srcOffset, srcOffset + length), dstOffset);
      }
    },
    close() {},
  });
  return { device, live, batches };
}

test('standard write, ordered copies, fence and read mapping with disjoint ranges', async () => {
  const { device, live } = fixture();
  const src = device.createBuffer({ size: 32, usage: COPY_SRC | COPY_DST });
  const dst = device.createBuffer({ size: 32, usage: MAP_READ | COPY_DST });
  const data = Uint16Array.from([11, 22, 33, 44, 55, 66]);
  device.queue.writeBuffer(src, 0, data.subarray(1), 1, 2);
  data.fill(0);
  device.queue.writeBuffer(src, 8, new DataView(Uint8Array.from([4, 7, 8, 9, 6]).buffer, 1), 0, 4);
  const a = device.createCommandEncoder(), b = device.createCommandEncoder();
  a.copyBufferToBuffer(src, 0, dst, 8, 4);
  b.copyBufferToBuffer(src, 8, dst, 16, 4);
  assert.equal(device.queue.submit([a.finish(), b.finish()]), undefined);
  await device.queue.onSubmittedWorkDone();
  const mapping = dst.mapAsync(MAP_READ, 8, 16);
  assert.equal(dst.mapState, 'pending');
  await mapping;
  assert.equal(dst.mapState, 'mapped');
  assert.throws(() => dst.getMappedRange(), { name: 'OperationError' });
  const first = dst.getMappedRange(8, 8);
  assert.deepEqual([...new Uint16Array(first)], [33, 44, 0, 0]);
  assert.throws(() => dst.getMappedRange(8, 4), { name: 'OperationError' });
  assert.deepEqual([...new Uint8Array(dst.getMappedRange(16, 4))], [7, 8, 9, 6]);
  new Uint8Array(first).fill(99);
  dst.unmap();
  assert.throws(() => new Uint8Array(first), TypeError);
  await dst.mapAsync(MAP_READ, 8, 8);
  assert.deepEqual([...new Uint16Array(dst.getMappedRange(8, 8))], [33, 44, 0, 0]);
  device.destroy();
  assert.equal(dst.mapState, 'unmapped');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(live.size, 0);
});

test('mapping cancellation, submit-time availability and lifecycle', async () => {
  const { device } = fixture();
  const src = device.createBuffer({ size: 16, usage: COPY_SRC });
  const dst = device.createBuffer({ size: 16, usage: MAP_READ | COPY_DST });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(src, 0, dst, 0, 4);
  const recording = enc.finish();
  await assert.rejects(dst.mapAsync(MAP_READ, 4), { name: 'OperationError' });
  await assert.rejects(dst.mapAsync(MAP_READ, 0, 2), { name: 'OperationError' });
  const pending = dst.mapAsync(MAP_READ);
  await assert.rejects(dst.mapAsync(MAP_READ), { name: 'OperationError' });
  await expectValidation(device, () => device.queue.submit([recording]));
  await expectValidation(device, () => device.queue.writeBuffer(dst, 0, new ArrayBuffer(4)));
  await pending;
  dst.unmap();
  const cancelled = dst.mapAsync(MAP_READ);
  dst.unmap();
  await assert.rejects(cancelled, { name: 'AbortError' });
  await expectValidation(device, () => device.queue.submit([recording]));
  const next = device.createCommandEncoder();
  next.copyBufferToBuffer(src, 0, dst, 0, 4);
  device.queue.submit([next.finish()]);
  await device.queue.onSubmittedWorkDone();
  await expectValidation(device, () => device.queue.submit([recording]));
  const destroyed = dst.mapAsync(MAP_READ);
  dst.destroy();
  await assert.rejects(destroyed, { name: 'AbortError' });
  await assert.rejects(dst.mapAsync(MAP_READ));
  device.destroy();
});

test('validation rejects unsupported descriptors and bad writes before driver access', () => {
  const { device } = fixture();
  assert.throws(() => device.createBuffer({ size: 15, usage: COPY_SRC, mappedAtCreation: true }));
  const buffer = device.createBuffer({ size: 16, usage: COPY_DST });
  assert.throws(() => device.queue.writeBuffer(buffer, 0, new Uint16Array(2), 1, 2));
  assert.throws(() => device.queue.writeBuffer(buffer, 0, new Uint16Array(2), 0, 1));
  assert.throws(() => device.queue.writeBuffer(buffer, 0, new Uint32Array(1), -1));
  device.destroy();
});

test('mapped initialization and later write maps preserve untouched bytes', async () => {
  const { device } = fixture();
  for (const usage of [COPY_SRC, MAP_WRITE | COPY_SRC]) {
    const src = device.createBuffer({ size: 24, usage, mappedAtCreation: true });
    const dst = device.createBuffer({ size: 24, usage: MAP_READ | COPY_DST });
    const initial = src.getMappedRange(8, 8);
    new Uint32Array(initial).set([7, 11]);
    src.unmap();
    assert.throws(() => new Uint8Array(initial), TypeError);
    if (usage & MAP_WRITE) {
      await src.mapAsync(MAP_WRITE, 8, 16);
      assert.deepEqual([...new Uint32Array(src.getMappedRange(8, 8))], [7, 11]);
      new Uint32Array(src.getMappedRange(16, 8)).set([22, 33]);
      src.unmap();
    }
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(src, 0, dst, 0, 24);
    device.queue.submit([encoder.finish()]);
    await dst.mapAsync(MAP_READ);
    assert.deepEqual([...new Uint32Array(dst.getMappedRange())], [0, 0, 7, 11, ...(usage & MAP_WRITE ? [22, 33] : [0, 0])]);
    src.destroy();
    dst.destroy();
  }
  await expectValidation(device, () => device.createBuffer({ size: 8, usage: MAP_WRITE | COPY_DST }));
  const empty = device.createBuffer({ size: 0, usage: COPY_SRC, mappedAtCreation: true });
  assert.equal(empty.getMappedRange().byteLength, 0);
  empty.unmap();
  await device.queue.onSubmittedWorkDone();
  device.destroy();
});

test('implicit copy sizes, read mapping empty ranges and consumed invalid submissions', async () => {
  const { device } = fixture();
  const src = device.createBuffer({ size: 24, usage: COPY_SRC | COPY_DST });
  const dst = device.createBuffer({ size: 24, usage: MAP_READ | COPY_DST });
  device.queue.writeBuffer(src, 0, new Uint32Array([1, 2, 3, 4, 5, 6]));
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(src, dst);
  enc.copyBufferToBuffer(src, 16, dst, 0);
  device.queue.submit([enc.finish()]);
  await dst.mapAsync(MAP_READ);
  const full = dst.getMappedRange();
  assert.deepEqual([...new Uint32Array(full)], [5, 6, 3, 4, 5, 6]);
  assert.equal(dst.getMappedRange(24, 0).byteLength, 0);
  assert.throws(() => dst.getMappedRange(8, 0), { name: 'OperationError' });
  dst.unmap();
  const duplicate = device.createCommandEncoder().finish();
  await expectValidation(device, () => device.queue.submit([duplicate, duplicate]));
  await expectValidation(device, () => device.queue.submit([duplicate]));
  const fresh = device.createCommandEncoder().finish();
  await expectValidation(device, () => device.queue.submit([{}, fresh]));
  await expectValidation(device, () => device.queue.submit([fresh]));
  device.destroy();
});

test('scope filters and events belong to the device that issued an operation', async () => {
  const { device } = fixture(), { device: other } = fixture();
  const bad = { size: 16, usage: 0 };
  assert.throws(() => device.pushErrorScope('invalid'), TypeError);
  await assert.rejects(device.popErrorScope(), { name: 'OperationError' });
  device.pushErrorScope('validation');
  device.pushErrorScope('out-of-memory');
  const invalid = device.createBuffer(bad);
  assert.equal(invalid.size, 16);
  await assert.rejects(invalid.mapAsync(MAP_READ), { name: 'OperationError' });
  assert.equal(await device.popErrorScope(), null);
  assert.ok(await device.popErrorScope() instanceof GPUValidationError);
  const event = new Promise(resolve => { other.onuncapturederror = resolve; });
  other.createBuffer(bad);
  assert.ok((await event).error instanceof GPUValidationError);
  invalid.destroy();
  device.destroy(); other.destroy();
  assert.equal((await device.lost).reason, 'destroyed');
});

test('scope pop tracks asynchronous work and device loss drains native objects', async () => {
  const live = new Set();
  let rejectWrite;
  const device = createBufferDevice({
    allocate(size) { const x = new Uint8Array(size); live.add(x); return x; },
    release(x) { assert.ok(live.delete(x)); },
    write() { return new Promise((_, reject) => { rejectWrite = reject; }); },
    close() { assert.equal(live.size, 0); },
  });
  const buffer = device.createBuffer({ size: 8, usage: COPY_DST });
  device.pushErrorScope('internal');
  device.queue.writeBuffer(buffer, 0, new Uint8Array(4));
  const popped = device.popErrorScope();
  device.pushErrorScope('internal');
  await new Promise(resolve => setImmediate(resolve));
  rejectWrite(new Error('fence reported device removal'));
  assert.ok(await popped instanceof GPUInternalError);
  assert.equal(await device.popErrorScope(), null);
  assert.deepEqual(await device.lost, { reason: 'unknown', message: 'fence reported device removal' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(live.size, 0);
});

test('allocation error type and label conversion precede native calls', async () => {
  let calls = 0;
  const device = createBufferDevice({
    allocate() { if (++calls === 1) throw Object.assign(new Error('allocation failed'), { code: 'DOE_JS_OUT_OF_MEMORY' }); return {}; },
    release() {}, close() {},
  });
  assert.throws(() => device.createBuffer({ size: 4, usage: COPY_SRC, label: { toString() { throw new Error('label'); } } }), /label/);
  assert.equal(calls, 0);
  device.pushErrorScope('out-of-memory');
  device.createBuffer({ size: 4, usage: COPY_SRC });
  assert.ok(await device.popErrorScope() instanceof GPUOutOfMemoryError);
  assert.equal(calls, 1);
  device.createBuffer({ size: 4, usage: COPY_SRC }).destroy();
  device.destroy();
  assert.equal((await device.lost).reason, 'destroyed');
});

test('a failed buffer recording invalidates earlier commands before any submit', async () => {
  const { device, batches } = fixture();
  const src = device.createBuffer({ size: 16, usage: COPY_SRC });
  const dst = device.createBuffer({ size: 16, usage: COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(src, 0, dst, 0, 16);
  encoder.clearBuffer(src);
  let invalid;
  await expectValidation(device, () => { invalid = encoder.finish(); });
  await expectValidation(device, () => device.queue.submit([invalid]));
  await device.queue.onSubmittedWorkDone();
  assert.equal(batches.length, 0);
  device.destroy();
});

test('abort takes precedence over a deferred map validation failure', async () => {
  const { device } = fixture();
  const buffer = device.createBuffer({ size: 16, usage: COPY_DST });
  device.pushErrorScope('validation');
  const pending = buffer.mapAsync(MAP_READ);
  assert.equal(buffer.mapState, 'pending');
  buffer.unmap();
  await assert.rejects(pending, error => error.name === 'AbortError' && typeof error.stack === 'string');
  assert.equal((await device.popErrorScope()).name, 'GPUValidationError');
  assert.equal(buffer.mapState, 'unmapped');
  device.destroy();
});

test('destroyed buffers in queued commands fail at submit, not recording', async () => {
  const { device, batches } = fixture();
  const src = device.createBuffer({ size: 16, usage: COPY_SRC | COPY_DST });
  const dst = device.createBuffer({ size: 16, usage: COPY_DST | MAP_READ });

  // Destroyed before recording: finish() succeeds, submit() reports validation error.
  src.destroy();
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(src, 0, dst, 0, 16);
  device.pushErrorScope('validation');
  const cmd = enc.finish();
  assert.equal(await device.popErrorScope(), null);
  await expectValidation(device, () => device.queue.submit([cmd]));

  // Destroyed before clearBuffer recording: finish() succeeds, submit() fails.
  const target = device.createBuffer({ size: 16, usage: COPY_DST });
  target.destroy();
  const enc2 = device.createCommandEncoder();
  enc2.clearBuffer(target, 0, 16);
  device.pushErrorScope('validation');
  const cmd2 = enc2.finish();
  assert.equal(await device.popErrorScope(), null);
  await expectValidation(device, () => device.queue.submit([cmd2]));

  // writeBuffer on destroyed buffer fails immediately in validation scope.
  await expectValidation(device, () => device.queue.writeBuffer(target, 0, new Uint32Array(4)));
  assert.equal(batches.length, 0);
  device.destroy();
});

test('deep error scope nesting, lost device inertness and cancelable uncapturederror', async () => {
  const { device } = fixture();
  const uncaptured = [];
  device.addEventListener('uncapturederror', event => {
    assert.equal(event.cancelable, true);
    event.preventDefault();
    assert.equal(event.defaultPrevented, true);
    uncaptured.push(event.error);
  });

  // Unmatched outer scopes + deep nesting.
  device.pushErrorScope('validation');
  for (let i = 0; i < 10000; i++) device.pushErrorScope('out-of-memory');
  device.createBuffer({ size: 8, usage: 0 });
  for (let i = 0; i < 10000; i++) assert.equal(await device.popErrorScope(), null);
  assert.ok((await device.popErrorScope()) instanceof GPUValidationError);
  await assert.rejects(device.popErrorScope(), { name: 'OperationError' });

  // onSubmittedWorkDone parallel order.
  const order = [];
  await Promise.all([0, 1, 2, 3, 4].map(i => device.queue.onSubmittedWorkDone().then(() => order.push(i))));
  assert.deepEqual(order, [0, 1, 2, 3, 4]);

  // SameObject for lost promise and GPUDeviceLostInfo.
  const lostPromise = device.lost;
  assert.equal(device.lost, lostPromise);
  device.destroy();
  const lostA = await lostPromise;
  const lostB = await device.lost;
  assert.equal(lostA, lostB);
  assert.equal(lostA.reason, 'destroyed');

  // Operations on lost device are inert and suppress errors.
  device.pushErrorScope('validation');
  const lostBuf = device.createBuffer({ size: 16, usage: MAP_READ | COPY_DST });
  assert.equal(lostBuf.size, 16);
  const mappedLost = device.createBuffer({ size: 8, usage: COPY_SRC, mappedAtCreation: true });
  assert.equal(mappedLost.getMappedRange().byteLength, 8);
  mappedLost.unmap();
  const lostEnc = device.createCommandEncoder();
  lostEnc.copyBufferToBuffer(lostBuf, 0, mappedLost, 0, 8);
  device.queue.writeBuffer(lostBuf, 0, new Uint32Array([1, 2]));
  device.queue.submit([lostEnc.finish()]);
  await device.queue.onSubmittedWorkDone();
  await assert.rejects(lostBuf.mapAsync(MAP_READ), { name: 'AbortError' });
  assert.equal(await device.popErrorScope(), null);
  assert.equal(await device.popErrorScope(), null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(uncaptured.length, 0);
});

test('debug groups validate missing labels and balanced stack', async () => {
  const { device } = fixture();
  const enc = device.createCommandEncoder();
  assert.throws(() => enc.pushDebugGroup(), TypeError);
  assert.throws(() => enc.insertDebugMarker(), TypeError);
  enc.pushDebugGroup('a');
  enc.popDebugGroup();
  enc.popDebugGroup();
  await expectValidation(device, () => enc.finish());
  device.destroy();
});
