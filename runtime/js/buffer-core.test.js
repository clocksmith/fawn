import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createBufferCore, MAP_READ, COPY_DST, COPY_SRC } from './buffer-core.js';

const valid = { code: 'DOE_JS_VALIDATION' };

function mockDriver() {
  const live = new Set();
  const pending = [];
  let closed = false;
  const driver = {
    allocate(size) { const buffer = new Uint8Array(size); live.add(buffer); return buffer; },
    release(buffer) { assert.equal(live.delete(buffer), true); },
    write(buffer, offset, bytes) { assert.ok(live.has(buffer)); buffer.set(bytes, offset); },
    read(buffer, offset, length) { assert.ok(live.has(buffer)); return buffer.slice(offset, offset + length); },
    copy(batch) {
      return new Promise((resolve, reject) => pending.push({ batch, resolve, reject }));
    },
    close() { assert.equal(live.size, 0); assert.equal(pending.length, 0); closed = true; },
  };
  function complete(index = 0) {
    const [{ batch, resolve }] = pending.splice(index, 1);
    for (const { src, srcOffset, dst, dstOffset, length } of batch) {
      assert.ok(live.has(src) && live.has(dst));
      dst.set(src.subarray(srcOffset, srcOffset + length), dstOffset);
    }
    resolve();
  }
  return { driver, pending, live, complete, get closed() { return closed; } };
}

function record(core, src, dst, srcOffset = 0, dstOffset = 0) {
  const encoder = core.createCommandEncoder();
  encoder.copyBufferToBuffer(src, srcOffset, dst, dstOffset, 4);
  return encoder.finish();
}

async function checkValidation() {
  const mock = mockDriver();
  const core = createBufferCore(mock.driver);
  const foreign = createBufferCore(mockDriver().driver);
  const source = core.createBuffer(16, COPY_SRC | COPY_DST);
  const target = core.createBuffer(16, MAP_READ | COPY_DST);
  const other = foreign.createBuffer(16, COPY_SRC | COPY_DST);
  assert.throws(() => core.createBuffer(4, 2 ** 32 + COPY_SRC), valid);
  assert.throws(() => core.writeBuffer(other, 0, new Uint8Array(4)), valid);
  const encoder = core.createCommandEncoder();
  assert.throws(() => encoder.copyBufferToBuffer(source, 0, source, 0, 4), valid);
  assert.throws(() => encoder.copyBufferToBuffer(source, 0, target, 0, 20), valid);
  encoder.copyBufferToBuffer(source, 4, target, 8, 4);
  const recording = encoder.finish();
  assert.throws(() => encoder.finish(), valid);
  assert.throws(() => foreign.submit(recording), valid);
  assert.throws(() => core.submitMany([recording, recording]), valid);
  const stale = record(core, source, target);
  target.destroy();
  assert.throws(() => core.submitMany([recording, stale]), valid);
  await nextTurn();
  assert.equal(mock.pending.length, 0);
  await core.close();
  await foreign.close();
}

async function checkPipeline(depth) {
  const mock = mockDriver();
  const core = createBufferCore(mock.driver);
  const source = core.createBuffer(16, COPY_SRC | COPY_DST);
  const outputs = Array.from({ length: depth }, () => core.createBuffer(16, MAP_READ | COPY_DST));
  const original = Uint8Array.of(1, 2, 3, 4);
  const upload = core.writeBuffer(source, 4, original);
  original.fill(99);
  const commands = outputs.map(output => record(core, source, output, 4, 8));
  const first = core.submit(commands[0]);
  const firstFence = core.onSubmittedWorkDone();
  const read = core.readBuffer(outputs[0], 8, 4);
  // A pending host read of slot zero must not block dispatch to other slots.
  const rest = commands.slice(1).map(command => core.submit(command));
  assert.throws(() => core.submit(commands[0]), valid);
  outputs[0].destroy();
  assert.throws(() => core.readBuffer(outputs[0], 0, 4), valid);
  const overwrite = core.writeBuffer(source, 4, Uint8Array.of(8, 7, 6, 5));
  const reuse = core.submit(record(core, source, outputs[1], 4, 8));
  const secondRead = core.readBuffer(outputs[1], 8, 4);
  source.destroy();
  source.destroy();
  const closing = core.close();
  assert.strictEqual(core.close(), closing);
  assert.throws(() => core.createBuffer(4, COPY_SRC), valid);

  await upload;
  await nextTurn();
  assert.equal(mock.pending.length, depth, 'all submissions reached the GPU before its first completion');
  assert.equal(mock.live.size, depth + 1, 'destroyed buffers survive pending use');
  mock.complete();
  await first;
  await firstFence;
  assert.deepEqual(await read, Uint8Array.of(1, 2, 3, 4));
  assert.equal(mock.live.size, depth);
  assert.equal(mock.pending.length, depth - 1, 'the overwrite waits for all earlier uses of its source');
  while (mock.pending.length) mock.complete();
  await Promise.all(rest);
  await overwrite;
  await nextTurn();
  assert.equal(mock.pending.length, 1);
  assert.equal(mock.closed, false);
  mock.complete();
  await reuse;
  assert.deepEqual(await secondRead, Uint8Array.of(8, 7, 6, 5));
  await closing;
  assert.equal(mock.closed, true);
}

async function checkCompletionNotifications() {
  const mock = mockDriver();
  const core = createBufferCore(mock.driver);
  const src = core.createBuffer(4, COPY_SRC);
  const dst = core.createBuffer(4, COPY_DST | MAP_READ);
  const first = core.submit(record(core, src, dst));
  const second = core.submit(record(core, src, dst));
  let mapped = false;
  const read = core.readBuffer(dst, 0, 4).then(() => { mapped = true; });
  await nextTurn();
  mock.complete(1);
  await second;
  await nextTurn();
  assert.equal(mapped, false, 'later notifications cannot retire older leases on the same resource');
  mock.complete();
  await Promise.all([first, read]);
  await core.close();
}

async function checkFailure() {
  const mock = mockDriver();
  const core = createBufferCore(mock.driver);
  const src = core.createBuffer(4, COPY_SRC);
  const dst = core.createBuffer(4, COPY_DST | MAP_READ);
  const work = core.submit(record(core, src, dst));
  const workDone = core.onSubmittedWorkDone();
  const pendingRead = core.readBuffer(dst, 0, 4);
  src.destroy();
  dst.destroy();
  await nextTurn();
  mock.pending.shift().reject(new Error('device lost'));
  await assert.rejects(work, /device lost/);
  await assert.rejects(pendingRead, /device lost/);
  await assert.rejects(workDone, /device lost/);
  assert.throws(() => core.createCommandEncoder(), /device: failed/);
  await assert.rejects(core.close(), /device lost/);
  assert.equal(mock.closed, true);
}

async function checkEmptySubmitDoesNotReReportFailure() {
  const mock = mockDriver();
  const reported = [];
  const core = createBufferCore(mock.driver, err => reported.push(err));
  const empty = core.createCommandEncoder().finish();
  await core.submitMany([empty]);
  assert.equal(reported.length, 0);
  await core.close();
}

await checkValidation();
await checkPipeline(2);
await checkPipeline(3);
await checkCompletionNotifications();
await checkFailure();
await checkEmptySubmitDoesNotReReportFailure();
console.log('buffer-core.test: ok');
