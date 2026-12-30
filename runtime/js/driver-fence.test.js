// Queue work held back by a fence: its order, what a drain waits for, late errors, and the end of the device. Runs anywhere,
// on a driver in memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { GPUBufferUsage as B, GPUMapMode, GPUTextureUsage as T } from './gpu-constants.js';
import { submitRecorded } from './gpu-queue.js';
import { openFakeDevice } from './tests/fake-driver.js';

const ROOM = { maxBytes: 1 << 20 };
const SHADER = '@compute @workgroup_size(1) fn main() {}';
const turn = () => new Promise(resolve => { setImmediate(resolve); });
const refusal = (code, message = 'the driver says no') => new DriverError(DRIVER_ERROR[code], message);

function clearing(device, buffer) {
  const encoder = device.createCommandEncoder();
  encoder.clearBuffer(buffer);
  return encoder.finish();
}

/** Whether a promise has settled by now, after all microtasks. */
async function isSettled(promise) {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  await turn();
  return settled;
}

test('a device that switches nothing has no fence', async () => {
  const { driver, core } = await openFakeDevice({ isSwitchable: false });
  assert.equal(core.fence, null);
  assert.equal(core.driver, driver);
});

test('held work runs in the order of its calls, with the data of its calls', async () => {
  const { device, driver, fence, uncaptured } = await openFakeDevice();
  const { queue } = device;
  const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
  const doomed = device.createBuffer({ size: 16, usage: B.COPY_DST });
  const texture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: T.COPY_DST });
  const upload = device.createBuffer({ size: 8, usage: B.MAP_WRITE | B.COPY_SRC, mappedAtCreation: true });
  new Uint8Array(upload.getMappedRange()).fill(7);
  driver.names();

  const raised = fence.raise(ROOM);
  assert.deepEqual(driver.names(), ['onSubmittedWorkDone'], 'the drain asks for the end of earlier work');
  const bytes = Buffer.from([1, 2, 3, 4]); // slice() of a Buffer is no copy
  queue.writeBuffer(target, 4, bytes);
  bytes.fill(9);
  queue.writeTexture({ texture }, bytes, {}, [1, 1]);
  bytes.fill(0);
  const commands = clearing(device, target);
  queue.submit([commands]);
  upload.unmap();
  doomed.destroy();
  queue.writeBuffer(target, 0, Uint8Array.of(5, 6, 7, 8));
  const made = device.createBuffer({ size: 4, usage: B.COPY_DST });
  assert.deepEqual(driver.names(), ['writeMapped', 'createBuffer'], 'only objects and mapped memory pass');
  device.pushErrorScope('validation');
  queue.submit([commands]);
  assert.match((await device.popErrorScope()).message, /already submitted/, 'a spent command buffer stays spent');

  fence.lower();
  assert.equal(raised.isUp, false);
  assert.equal(await raised.lowered, 'released');
  const [write, image, submission, ...rest] = driver.calls;
  assert.deepEqual([write[0], write[2], write[3]], ['writeBuffer', 4, [1, 2, 3, 4]]);
  assert.deepEqual([image[0], image[2]], ['writeTexture', [9, 9, 9, 9]]);
  assert.equal(submission[0], 'submit');
  assert.equal(submission[1].length, 1);
  assert.ok(submission[1][0].commands.length > 0, 'a spent command buffer still has its commands in the fence');
  assert.deepEqual(rest.map(([name]) => name), ['unmapBuffer', 'destroyBuffer', 'writeBuffer']);
  driver.names();
  queue.writeBuffer(made, 0, bytes);
  assert.deepEqual(driver.names(), ['writeBuffer'], 'nothing is held any more');
  assert.deepEqual(uncaptured, []);
});

test('a drain waits for what was asked before the fence, and for the app to have it', async () => {
  const { device, driver, fence } = await openFakeDevice();
  const readable = () => device.createBuffer({ size: 8, usage: B.MAP_READ | B.COPY_DST });
  const events = [];
  const early = readable().mapAsync(GPUMapMode.READ).then(() => events.push('map'));
  const work = device.queue.onSubmittedWorkDone().then(() => events.push('work'));
  const pipeline = device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: SHADER }) } })
    .then(() => events.push('pipeline'));
  const raised = fence.raise(ROOM);
  const late = readable().mapAsync(GPUMapMode.READ).then(() => events.push('late map'));
  raised.drained.then(drained => events.push(drained));

  for (const method of ['onSubmittedWorkDone', 'mapBuffer']) {
    driver.finish(name => name === method);
    assert.equal(await isSettled(raised.drained), false, `drained after ${method}`);
  }
  driver.finish();
  await Promise.all([early, work, pipeline, raised.drained]);
  assert.deepEqual(events.slice(0, 3).sort(), ['map', 'pipeline', 'work']);
  assert.equal(events[3], true, 'the held map is not waited for');
  fence.lower();
  driver.finish();
  await late;
});

test('a fence that comes down early ends the drain', async () => {
  const { fence } = await openFakeDevice();
  const raised = fence.raise(ROOM);
  assert.throws(() => fence.raise(ROOM), /already up/);
  fence.lower();
  assert.equal(await raised.drained, false);
  assert.equal(fence.raise(ROOM).isUp, true, 'it can go up again');
});

test('answers keep their order when some requests were held', async () => {
  const { device, driver, fence } = await openFakeDevice();
  const order = [];
  const ask = (name, answer) => answer.then(() => order.push(name));
  const buffers = [0, 1].map(() => device.createBuffer({ size: 8, usage: B.MAP_READ | B.COPY_DST }));
  fence.raise(ROOM);
  const all = [ask('held map', buffers[0].mapAsync(GPUMapMode.READ)), ask('held work', device.queue.onSubmittedWorkDone())];
  fence.lower();
  all.push(ask('map', buffers[1].mapAsync(GPUMapMode.READ)), ask('work', device.queue.onSubmittedWorkDone()));
  driver.finish();
  await Promise.all(all);
  assert.deepEqual(order.filter(name => /map/.test(name)), ['held map', 'map']);
  assert.deepEqual(order.filter(name => /work/.test(name)), ['held work', 'work']);
});

test('a map that is cancelled while it is held ends its native mapping', async () => {
  const { device, driver, fence } = await openFakeDevice();
  const buffer = device.createBuffer({ size: 8, usage: B.MAP_READ | B.COPY_DST });
  fence.raise(ROOM);
  const map = buffer.mapAsync(GPUMapMode.READ);
  buffer.unmap();
  await assert.rejects(map, { name: 'AbortError' });
  driver.names();
  fence.lower();
  driver.finish();
  await turn();
  assert.deepEqual(driver.names(), ['mapBuffer', 'unmapBuffer']);
});

// === Errors ===

test('a scope waits for its held calls and reports the first call that failed', async () => {
  const { device, driver, fence, uncaptured } = await openFakeDevice();
  const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
  const spent = clearing(device, target);
  device.queue.submit([spent]);
  fence.raise(ROOM);
  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('validation');
  device.pushErrorScope('internal');
  driver.failures.set('writeBuffer', refusal('VALIDATION', 'from the driver'));
  device.queue.writeBuffer(target, 0, new Uint8Array(4)); // first, but known last
  device.queue.submit([spent]);
  const [internal, validation, memory] = [1, 2, 3].map(() => device.popErrorScope());
  device.pushErrorScope('validation');
  device.queue.submit([spent]);
  assert.match((await device.popErrorScope()).message, /already submitted/, 'a scope without held calls answers at once');
  for (const answer of [internal, validation, memory]) assert.equal(await isSettled(answer), false);
  fence.lower();
  assert.match((await validation).message, /from the driver/);
  assert.equal(await internal, null);
  assert.equal(await memory, null);
  assert.deepEqual(uncaptured, []);
});

for (const [name, failure] of [
  ['a bug with a code', Object.assign(new TypeError('a bug'), { code: 'ERR_INVALID_ARG_TYPE' })],
  ['a symbol', () => Symbol('odd')],
]) test(`${name} at a submission is an error of its own scope, and the calls behind it still run`, async () => {
  const { device, driver, fence, uncaptured } = await openFakeDevice();
  const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
  fence.raise(ROOM);
  device.pushErrorScope('internal');
  device.queue.submit([clearing(device, target)]);
  const answer = device.popErrorScope();
  device.queue.writeBuffer(target, 0, new Uint8Array(4));
  // Not an error of the contract. Outside a fence it would reach the caller of submit().
  driver.failures.set('submit', failure);
  driver.names();
  fence.lower();
  assert.equal((await answer).constructor.name, 'GPUInternalError');
  assert.deepEqual(driver.names(), ['submit', 'writeBuffer']);
  assert.equal(await isSettled(device.lost), false);
  assert.deepEqual(uncaptured, []);
});

for (const [name, failure, kind] of [
  ['a mistake', () => refusal('VALIDATION'), 'GPUInternalError'],
  ['something it cannot do', () => refusal('UNSUPPORTED'), 'GPUInternalError'],
  ['no memory', () => refusal('OUT_OF_MEMORY'), 'GPUOutOfMemoryError'],
  ['no memory, after it reported the loss itself', driver => () => {
    const error = refusal('OUT_OF_MEMORY');
    driver.onLost(`a submission could not run: ${error.message}`, error);
    return error;
  }, 'GPUOutOfMemoryError'],
]) {
  test(`work that the app was told is taken loses the device when the driver finds ${name}`, async () => {
    const { device, driver, fence, uncaptured } = await openFakeDevice();
    const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
    const readable = device.createBuffer({ size: 8, usage: B.MAP_READ | B.COPY_DST });
    const commands = clearing(device, target);
    fence.raise(ROOM);
    const filter = kind === 'GPUInternalError' ? 'internal' : 'out-of-memory';
    device.pushErrorScope(filter); // stays open and must hear nothing
    device.pushErrorScope(filter);
    assert.equal(submitRecorded(device.queue, [commands]), true);
    const own = device.popErrorScope();
    device.pushErrorScope(filter);
    assert.equal(submitRecorded(device.queue, [commands]), true, 'a recording runs again');
    const behind = device.popErrorScope();
    const map = assert.rejects(readable.mapAsync(GPUMapMode.READ), { name: 'AbortError' });
    const events = [];
    const heard = [own.then(error => events.push(error.constructor.name)), device.lost.then(({ reason }) => events.push(reason))];
    driver.failures.set('submit', failure(driver));
    driver.names();
    fence.lower();
    await Promise.all([...heard, map]);
    assert.deepEqual(events, [kind, 'unknown'], 'the error comes before the loss');
    assert.equal(await behind, null);
    assert.equal(await device.popErrorScope(), null);
    assert.match((await device.lost).message, /could not run: the driver says no/);
    await turn();
    assert.deepEqual(driver.names(), ['submit', 'close'], 'nothing behind the refused work runs');
    assert.deepEqual(uncaptured, []);
    assert.equal(submitRecorded(device.queue, [commands]), false, 'a lost device takes nothing');
  });
}

test('a scope that is still open at the loss gives null, and the loss has the reason', async () => {
  const { device, driver, fence, uncaptured } = await openFakeDevice();
  const commands = clearing(device, device.createBuffer({ size: 16, usage: B.COPY_DST }));
  fence.raise(ROOM);
  device.pushErrorScope('internal');
  assert.equal(submitRecorded(device.queue, [commands]), true);
  driver.failures.set('submit', refusal('INTERNAL'));
  fence.lower();
  assert.equal(await device.popErrorScope(), null);
  assert.match((await device.lost).message, /an accepted submission could not run: the driver says no/);
  await turn();
  assert.deepEqual(uncaptured, []);
});

for (const [name, call, check] of [
  ['recorded work', ({ device, commands }) => submitRecorded(device.queue, [commands]), result => assert.equal(result, false)],
  ['work', ({ device, spare }) => device.queue.submit([spare])],
  ['a write', ({ device, target }) => device.queue.writeBuffer(target, 0, new Uint8Array(4))],
  ['a request', ({ device }) => device.queue.onSubmittedWorkDone(), result => result],
  ['a map', ({ readable }) => readable.mapAsync(GPUMapMode.READ), result => assert.rejects(result, { name: 'AbortError' })],
  ['an end', ({ target }) => target.destroy()],
]) {
  test(`${name} that fills the fence never reaches the driver when an earlier call loses the device`, async () => {
    const { device, driver, fence, uncaptured } = await openFakeDevice();
    const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
    const readable = device.createBuffer({ size: 8, usage: B.MAP_READ | B.COPY_DST });
    const [commands, spare] = [clearing(device, target), clearing(device, target)];
    const raised = fence.raise({ maxBytes: 256 }); // room for one call
    assert.equal(submitRecorded(device.queue, [commands]), true);
    assert.equal(raised.isUp, true);
    driver.failures.set('submit', refusal('INTERNAL'));
    driver.names();
    const result = call({ device, target, readable, commands, spare });
    await check?.(result);
    assert.match((await device.lost).message, /could not run/);
    await turn();
    assert.deepEqual(driver.names(), ['submit', 'close']);
    assert.deepEqual(uncaptured.map(({ constructor }) => constructor.name), ['GPUInternalError']);
  });
}

for (const [name, answer] of [
  ['rejects', () => Promise.reject(refusal('DEVICE_LOST'))],
  ['resolves', () => Promise.resolve()],
  ['never answers', () => new Promise(() => {})],
]) {
  test(`no fence is up when the driver reports a loss at the start of the drain and then ${name}`, async () => {
    const { device, driver, fence } = await openFakeDevice();
    const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
    driver.onSubmittedWorkDone = () => {
      driver.onLost('the GPU is gone');
      return answer();
    };
    assert.throws(() => fence.raise(ROOM), { code: DRIVER_ERROR.DEVICE_LOST, message: 'the GPU is gone' });
    assert.equal((await device.lost).message, 'the GPU is gone');
    driver.names();
    target.destroy();
    assert.deepEqual(driver.names(), ['destroyBuffer'], 'nothing is held');
    await turn();
  });
}

test('the end of a cancelled map may fill the fence and find the loss', async () => {
  const { device, driver, fence } = await openFakeDevice();
  const readable = device.createBuffer({ size: 8, usage: B.MAP_READ | B.COPY_DST });
  const commands = clearing(device, device.createBuffer({ size: 16, usage: B.COPY_DST }));
  const map = assert.rejects(readable.mapAsync(GPUMapMode.READ), { name: 'AbortError' });
  readable.unmap();
  fence.raise({ maxBytes: 256 });
  assert.equal(submitRecorded(device.queue, [commands]), true);
  driver.failures.set('submit', refusal('INTERNAL'));
  driver.names();
  driver.finish(method => method === 'mapBuffer'); // the frontend ends the mapping now, and nobody catches an error there
  await map;
  assert.equal((await device.lost).reason, 'unknown');
  await turn();
  assert.deepEqual(driver.names(), ['submit', 'close']);
});

test('a scope that also waits for calls behind the refused work answers before the loss', async () => {
  const { device, driver, fence } = await openFakeDevice();
  const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
  fence.raise(ROOM);
  device.pushErrorScope('internal');
  assert.equal(submitRecorded(device.queue, [clearing(device, target)]), true);
  device.queue.writeBuffer(target, 0, new Uint8Array(4));
  const events = [];
  const all = [
    device.lost.then(({ reason }) => events.push(reason)),
    device.popErrorScope().then(error => events.push(error.constructor.name)),
  ];
  driver.failures.set('submit', refusal('INTERNAL'));
  fence.lower();
  await Promise.all(all);
  assert.deepEqual(events, ['GPUInternalError', 'unknown']);
});

for (const code of ['INTERNAL', 'DEVICE_LOST']) {
  test(`no fence is up when the driver throws ${code} at the start of the drain`, async () => {
    const { device, driver, fence } = await openFakeDevice();
    driver.failures.set('onSubmittedWorkDone', refusal(code));
    assert.throws(() => fence.raise(ROOM), { code: DRIVER_ERROR[code] });
    if (code === 'DEVICE_LOST') {
      assert.equal((await device.lost).reason, 'unknown');
      return;
    }
    driver.names();
    const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
    device.queue.writeBuffer(target, 0, new Uint8Array(4));
    assert.deepEqual(driver.names(), ['createBuffer', 'writeBuffer'], 'nothing is held');
    assert.equal(fence.raise(ROOM).isUp, true);
  });

  test(`a drain that the driver ends with ${code} is no success`, async () => {
    const { device, driver, core, fence } = await openFakeDevice();
    const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
    const raised = fence.raise(ROOM);
    device.queue.writeBuffer(target, 0, new Uint8Array(4));
    driver.names();
    driver.waiting[0].reject(refusal(code));
    assert.equal(await raised.drained, false);
    assert.equal(raised.isUp, false);
    const isLost = code === 'DEVICE_LOST';
    assert.equal(await raised.lowered, isLost ? 'lost' : 'failed');
    assert.equal(core.isLost, isLost);
    if (!isLost) assert.deepEqual(driver.names(), ['writeBuffer'], 'the held work runs');
  });
}

test('recorded work that is wrong at the call is refused at the call', async () => {
  const { device, driver, fence } = await openFakeDevice();
  const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
  const commands = clearing(device, target);
  fence.raise(ROOM);
  target.destroy();
  device.pushErrorScope('validation');
  assert.equal(submitRecorded(device.queue, [commands]), false);
  assert.match((await device.popErrorScope()).message, /is destroyed/);
  driver.names();
  fence.lower();
  assert.deepEqual(driver.names(), ['destroyBuffer']);
});

// === The end ===

for (const [name, end, reason] of [
  ['destroy()', ({ device }) => device.destroy(), 'destroyed'],
  ['a loss', ({ driver }) => driver.onLost('the GPU is gone'), 'unknown'],
]) {
  test(`${name} drops held work and answers everyone who waits`, async () => {
    const context = await openFakeDevice();
    const { device, driver, fence, uncaptured } = context;
    const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
    const readable = device.createBuffer({ size: 8, usage: B.MAP_READ | B.COPY_DST });
    const module = device.createShaderModule({ code: SHADER });
    const raised = fence.raise(ROOM);
    device.pushErrorScope('validation');
    device.queue.writeBuffer(target, 0, new Uint8Array(4));
    const scope = device.popErrorScope();
    const map = assert.rejects(readable.mapAsync(GPUMapMode.READ), { name: 'AbortError' });
    const work = device.queue.onSubmittedWorkDone();
    const pipeline = device.createComputePipelineAsync({ layout: 'auto', compute: { module } });
    driver.names();
    end(context);
    target.destroy();
    assert.equal(raised.isUp, false);
    fence.lower();
    await Promise.all([map, work, pipeline]);
    assert.equal(await scope, null);
    assert.equal(await raised.drained, false);
    assert.equal(await raised.lowered, 'lost');
    assert.equal((await device.lost).reason, reason);
    await turn();
    assert.deepEqual(driver.names(), reason === 'destroyed' ? ['close'] : ['destroyBuffer', 'close']);
    assert.throws(() => fence.raise(ROOM), { code: DRIVER_ERROR.DEVICE_LOST });
    assert.deepEqual(uncaptured, []);
  });
}

test('more data than the fence may hold lowers it at that call', async () => {
  const { device, driver, fence } = await openFakeDevice();
  const target = device.createBuffer({ size: 1 << 16, usage: B.COPY_DST });
  const raised = fence.raise({ maxBytes: 100_000 });
  driver.names();
  device.queue.writeBuffer(target, 0, new Uint8Array(1 << 16).fill(1));
  assert.deepEqual(driver.names(), []);
  device.queue.writeBuffer(target, 0, new Uint8Array(1 << 16).fill(2));
  assert.deepEqual(driver.calls.map(([method, , , bytes]) => [method, bytes[0]]), [['writeBuffer', 1], ['writeBuffer', 2]]);
  assert.equal(raised.isUp, false);
  assert.equal(await raised.lowered, 'full');
  assert.equal(await raised.drained, false);
});

test('endless small calls lower the fence too', async () => {
  const { device, fence } = await openFakeDevice();
  const target = device.createBuffer({ size: 16, usage: B.COPY_DST });
  const raised = fence.raise({ maxBytes: 10_000 });
  let count = 0;
  while (raised.isUp && count < 1000) {
    device.queue.submit([clearing(device, target)]);
    count++;
  }
  assert.ok(count < 100, `${count} calls`);
});
