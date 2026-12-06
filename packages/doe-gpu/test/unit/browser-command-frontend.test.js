import assert from 'node:assert/strict';
import browser, { createBrowserCommandFrontend } from '../../src/browser.js';

assert.equal(browser.createBrowserCommandFrontend, createBrowserCommandFrontend);
const log = [];
let signalLoss;
let failBatch = false;
class BufferHandle {}
const buffer = new BufferHandle();
const native = {
  lost: new Promise((resolve) => { signalLoss = resolve; }),
  queue: {
    fawnCommandBatchVersion: 2,
    submit(commands) { log.push(['submit', commands]); },
    onSubmittedWorkDone() { return Promise.resolve(); },
    fawnSubmitCommandBatch(bytes, resources) {
      log.push(['batch', new Uint8Array(bytes), resources]);
      return failBatch ? Promise.reject(new Error('GPU refused batch')) : Promise.resolve();
    },
  },
  createCommandEncoder(descriptor) {
    log.push(['encoder', descriptor]);
    return {
      clearBuffer(...args) { log.push(['clear', args]); },
      finish(descriptor) { return descriptor; },
    };
  },
};
const frontend = createBrowserCommandFrontend(native);
const descriptor = { label: 'original' };
const encoder = frontend.createCommandEncoder(descriptor);
descriptor.label = 'changed';
encoder.clearBuffer(buffer);
const recorded = encoder.finish({ label: 'done' });
assert.deepEqual(log, [], 'recording must not create a native encoder');
assert.throws(() => encoder.finish(), /already finished/);
assert.throws(() => encoder.clearBuffer(buffer), /already finished/);
assert.throws(() => createBrowserCommandFrontend(native).submit(recorded), /another frontend/);
await frontend.submit(recorded);
assert.deepEqual(log, [
  ['encoder', { label: 'original' }], ['clear', [buffer]], ['submit', [{ label: 'done' }]],
]);
frontend.setRoute('fawn-batch');
assert.equal(frontend.route, 'fawn-batch');
const pending = frontend.submit(recorded);
assert.equal(log.length, 4, 'same recording must enqueue without replaying a native encoder');
const [, packet, resources] = log[3];
assert.deepEqual(resources, [buffer]);
assert.equal(new DataView(packet.buffer).getUint32(4, true), 2);
frontend.setRoute('webgpu');
const next = frontend.submit(recorded);
await Promise.all([pending, next]);
assert.deepEqual(log.map(([kind]) => kind), ['encoder', 'clear', 'submit', 'batch', 'encoder', 'clear', 'submit']);
const ordinary = createBrowserCommandFrontend({ ...native,
  queue: { ...native.queue, fawnCommandBatchVersion: 0 },
});
assert.throws(() => ordinary.setRoute('fawn-batch'), { code: 'DOE_UNSUPPORTED' });
assert.equal(ordinary.route, 'webgpu');
assert.throws(() => frontend.setRoute('guess'), /expected webgpu or fawn-batch/);
assert.equal(frontend.route, 'webgpu');
const multi = frontend.createCommandEncoder();
const pass = multi.beginComputePass();
assert.throws(() => multi.finish(), /not active/);
pass.end();
assert.throws(() => pass.dispatchWorkgroups(1), /not active/);
multi.finish();
frontend.setRoute('fawn-batch');
failBatch = true;
await assert.rejects(frontend.submit(recorded), /GPU refused batch/);
assert.equal(log.filter(([kind]) => kind === 'submit').length, 2, 'failure must not fall back');
signalLoss({ reason: 'destroyed' });
await native.lost;
assert.throws(() => frontend.submit(recorded), /device is lost/);
assert.throws(() => frontend.createCommandEncoder(), /device is lost/);
console.log('browser-command-frontend.test: ok');
