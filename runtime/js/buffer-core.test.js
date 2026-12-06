import assert from 'node:assert/strict';
import { createBufferCore, MAP_READ, COPY_DST, COPY_SRC } from './buffer-core.js';

const valid = { code: 'DOE_JS_VALIDATION' };
const live = new Set();
const submissions = [];
function mockDriver() {
  return {
    allocate(size) { const b = new Uint8Array(size); live.add(b); return b; },
    release(b) { assert.equal(live.delete(b), true); },
    write(b, off, src) { b.set(src, off); },
    read(b, off, len) { return b.slice(off, off + len); },
    copyAndWait(batch) {
      submissions.push(batch);
      for (const { src, srcOffset, dst, dstOffset, length } of batch) {
        dst.set(src.subarray(srcOffset, srcOffset + length), dstOffset);
      }
    },
    close() {},
  };
}
const core = createBufferCore(mockDriver());
const foreign = createBufferCore(mockDriver());
const source = core.createBuffer(16, COPY_SRC | COPY_DST);
const target = core.createBuffer(16, MAP_READ | COPY_DST);
const other = foreign.createBuffer(16, COPY_SRC | COPY_DST);
assert.throws(() => core.createBuffer(4, 2 ** 32 + COPY_SRC), valid);
assert.throws(() => core.writeBuffer(other, 0, new Uint8Array(4)), valid);
core.writeBuffer(source, 4, new Uint8Array([1, 2, 3, 4]));
const encoder = core.createCommandEncoder();
assert.throws(() => encoder.copyBufferToBuffer(source, 0, source, 0, 4), valid);
assert.throws(() => encoder.copyBufferToBuffer(source, 0, target, 0, 20), valid);
encoder.copyBufferToBuffer(source, 4, target, 8, 4);
const recording = encoder.finish();
assert.throws(() => encoder.finish(), valid);
assert.throws(() => foreign.submit(recording), valid);
assert.equal(submissions.length, 0);
core.submit(recording);
assert.deepEqual(core.readBuffer(target, 8, 4), new Uint8Array([1, 2, 3, 4]));
assert.throws(() => core.submit(recording), valid);
const stale = core.createCommandEncoder();
stale.copyBufferToBuffer(source, 4, target, 0, 4);
const pending = stale.finish();
source.destroy();
source.destroy();
assert.throws(() => core.submit(pending), valid);
assert.equal(submissions.length, 1);
core.close();
core.close();
foreign.close();
assert.equal(live.size, 0);
assert.throws(() => core.createBuffer(4, COPY_SRC), valid);

const driver = mockDriver();
const failed = createBufferCore({ ...driver, copyAndWait() { throw new Error('driver failed'); } });
const a = failed.createBuffer(4, COPY_SRC);
const b = failed.createBuffer(4, COPY_DST);
const command = failed.createCommandEncoder();
command.copyBufferToBuffer(a, 0, b, 0, 4);
assert.throws(() => failed.submit(command.finish()), /driver failed/);
assert.throws(() => failed.createCommandEncoder(), /device: failed/);
failed.close();
assert.equal(live.size, 0);
console.log('buffer-core.test: ok');
