// What an application sees when the driver cannot record or submit its commands: its own error, then a lost device.
//   node build-host-library.js && node --test gpu-refused-submit.test.js
import assert from 'node:assert/strict';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { GPUBufferUsage as B, GPUMapMode } from './gpu-constants.js';
import { gpuWithDriver, readWords, skipReason, submit } from './tests/frontend-fixture.js';
import { testUnless } from './tests/test-unless.js';

const COPIED = B.COPY_SRC | B.COPY_DST;
const NO_MEMORY = () => new DriverError(DRIVER_ERROR.OUT_OF_MEMORY, 'the test has no memory');

const turn = () => new Promise(resolve => { setImmediate(() => setImmediate(resolve)); });

/** A device on a driver that `control` can stop: at its next recording, at its next submission, or from seeing progress. */
async function stoppableDevice() {
  const control = { recording: null, isRefusing: false, isHeld: false, submissions: 0, events: [] };
  const adapter = await gpuWithDriver(driver => {
    const { queue } = driver, { native } = queue, record = driver.record ? 'record' : 'encode', original = driver[record];
    let seen = 0;
    driver[record] = function stopped(commands) {
      original.call(this, commands);
      const error = control.recording;
      control.recording = null;
      if (error !== null) throw error;
    };
    queue.native = Object.create(native, {
      submit: { value: (...work) => {
        if (control.isRefusing) return -2; // what Vulkan calls VK_ERROR_OUT_OF_DEVICE_MEMORY. Elsewhere any failure is not zero.
        control.submissions++;
        return native.submit(...work);
      } },
      completed: { value: () => (control.isHeld ? seen : (seen = native.completed())) },
      arm: { value: serial => (control.isHeld ? 0 : native.arm(serial)) }, // 0: not reached yet
    });
    control.queue = queue;
  }).requestAdapter();
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', event => {
    event.preventDefault();
    control.events.push(event.error.constructor.name);
  });
  device.lost.then(({ reason, message }) => control.events.push(reason, message));
  return { device, control };
}

for (const [name, stop, cause] of [
  ['the queue refuses', control => { control.isRefusing = true; }, /^a submission could not run: \w+: /],
  ['cannot be recorded', control => { control.recording = NO_MEMORY(); }, /^a submission could not run: .*the test has no memory$/],
]) {
  testUnless(skipReason())(`a submission that ${name} reports its error, then loses the device`, async () => {
    const { device, control } = await stoppableDevice();
    const source = device.createBuffer({ size: 16, usage: COPIED }), target = device.createBuffer({ size: 16, usage: COPIED });
    const readable = device.createBuffer({ size: 16, usage: B.MAP_READ | B.COPY_DST });
    control.isHeld = true;
    submit(device, encoder => encoder.copyBufferToBuffer(source, 0, readable, 0, 16));
    const map = assert.rejects(readable.mapAsync(GPUMapMode.READ), { name: 'AbortError' });
    const done = device.queue.onSubmittedWorkDone(), accepted = control.submissions;
    stop(control);
    submit(device, encoder => encoder.copyBufferToBuffer(source, 0, target, 0, 16));
    await turn();
    const [error, reason, message] = control.events;
    assert.ok(error === 'GPUOutOfMemoryError' || error === 'GPUInternalError', error);
    assert.equal(reason, 'unknown');
    assert.match(message, cause);
    await Promise.all([map, done]);

    control.isRefusing = false;
    device.queue.writeBuffer(target, 0, Uint32Array.of(1));
    submit(device, encoder => encoder.clearBuffer(target));
    await device.queue.onSubmittedWorkDone();
    assert.equal(control.submissions, accepted, 'nothing is submitted after a loss');
    assert.equal(control.events.length, 3, 'a lost device reports nothing');

    // The accepted copy still runs, so the driver stays open until it has ended.
    await turn();
    assert.equal(control.queue.isClosed, false);
    control.isHeld = false;
    for (let i = 0; i < 1000 && !control.queue.isClosed; i++) {
      control.queue.settle();
      await turn();
    }
    assert.equal(control.queue.isClosed, true);
  });
}

testUnless(skipReason())('queue writes that cannot be submitted lose the device, and the wait for them ends', async () => {
  const { device, control } = await stoppableDevice();
  const written = device.createBuffer({ size: 8, usage: COPIED }), other = device.createBuffer({ size: 8, usage: COPIED });
  control.isHeld = true; // the buffer stays in use, so that the write is recorded and not made at once
  submit(device, encoder => encoder.copyBufferToBuffer(written, 0, other, 0, 8));
  device.queue.writeBuffer(written, 0, Uint32Array.of(5, 6));
  control.isRefusing = true;
  const done = device.queue.onSubmittedWorkDone();
  await turn();
  assert.match(control.events[2], /^a submission could not run: /);
  await done;
  control.isHeld = false;
  control.queue.settle();
});

testUnless(skipReason())('a submission that the application got wrong loses nothing', async () => {
  const { device, control } = await stoppableDevice();
  try {
    const written = device.createBuffer({ size: 8, usage: COPIED });
    device.queue.writeBuffer(written, 0, Uint32Array.of(7, 8));
    control.recording = new DriverError(DRIVER_ERROR.VALIDATION, 'the test did something wrong');
    submit(device, encoder => encoder.clearBuffer(written));
    assert.deepEqual(await readWords(device, written), [7, 8]);
    assert.deepEqual(control.events, ['GPUValidationError']);
  } finally {
    device.destroy();
  }
});
