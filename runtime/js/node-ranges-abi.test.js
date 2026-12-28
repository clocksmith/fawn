// The ranges of node-ranges-abi.h, through whichever native module of this platform is built. Build its library, then:
//   DOE_JS_METAL_NODE_ABI=/absolute/doe_js_metal.node node --test node-ranges-abi.test.js
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, markAsUntransferable, parentPort, workerData } from 'node:worker_threads';
import { RangePool } from './gpu-range-pool.js';

const SIZE = 1 << 20, OWN_SIZE = 16 << 20, PAGE = 4096, FILL = 7;
const variable = { darwin: 'DOE_JS_METAL_NODE_ABI', linux: 'DOE_JS_VULKAN_NODE_ABI', win32: 'DOE_JS_D3D12_NODE_ABI' }[process.platform];
const abiPath = process.env[variable], self = fileURLToPath(import.meta.url), MOVE = '--move', UNTRANSFERABLE = '--untransferable';
const canMove = typeof ArrayBuffer.prototype.transfer === 'function';
const run = abiPath && isMainThread && !process.argv.includes(MOVE) && !process.argv.includes(UNTRANSFERABLE) ? test : () => {};
const openTransport = () => createRequire(import.meta.url)(abiPath).openTransport();
const holds = (buffer, value) => new Uint8Array(buffer).every((byte) => byte === value);

run('a range holds zeros, is released once, and needs no open transport', () => {
  const native = openTransport(), range = native.create_range(SIZE);
  assert.equal(range.byteLength, SIZE);
  assert.ok(holds(range, 0));
  new Uint8Array(range).fill(FILL);
  native.close();
  assert.equal(native.release_range(range), true);
  assert.equal(range.byteLength, 0, 'detached');
  assert.equal(native.release_range(range), false);
  const other = new ArrayBuffer(SIZE);
  assert.equal(native.release_range(other), false);
  assert.equal(other.byteLength, SIZE, 'an ArrayBuffer of the app is left alone');
  for (const size of [0, -1, NaN, 1e18, undefined]) assert.equal(native.create_range(size), null, `${size} bytes`);
  for (const value of [null, {}, new Uint8Array(1)]) assert.equal(native.release_range(value), false);
});

run('a range that the app moved belongs to the app', { skip: !canMove }, () => {
  const native = openTransport(), range = native.create_range(SIZE);
  new Uint8Array(range).fill(FILL);
  const moved = range.transfer();
  assert.equal(native.release_range(range), false);
  assert.equal(native.release_range(moved), false);
  assert.ok(holds(moved, FILL));
  native.close();
});

// In a process of its own, because reading pages that are gone ends it.
run('memory that a worker gave away outlives the worker', { skip: !canMove }, () => {
  const { status, signal, stdout, stderr } = spawnSync(process.execPath, [self, MOVE], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(signal, null, stderr);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /all there/);
});

// In a process of its own, because detaching or finalizing a marked external buffer aborted Node 26.
run('an untransferable range is left intact without crashing on release or exit', () => {
  const { status, signal, stdout, stderr } = spawnSync(process.execPath, [self, UNTRANSFERABLE], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(signal, null, stderr);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /marked intact/);
});

run('a stubbed ArrayBuffer.prototype.transfer does not unmap a live range', { skip: !canMove }, () => {
  const native = openTransport(), range = native.create_range(SIZE);
  new Uint8Array(range).fill(FILL);
  const original = ArrayBuffer.prototype.transfer;
  try {
    ArrayBuffer.prototype.transfer = () => {};
    assert.equal(native.release_range(range), false);
    assert.equal(range.byteLength, SIZE);
    assert.ok(holds(range, FILL));
  } finally {
    ArrayBuffer.prototype.transfer = original;
  }
  assert.equal(native.release_range(range), true);
  assert.equal(range.byteLength, 0);
  native.close();
});

if (!isMainThread && workerData === MOVE) {
  const range = openTransport().create_range(SIZE);
  new Uint8Array(range).fill(FILL);
  const moved = range.transfer();
  parentPort.postMessage(moved, [moved]);
} else if (isMainThread && process.argv.includes(MOVE)) {
  const worker = new Worker(self, { workerData: MOVE });
  let received;
  worker.on('message', (buffer) => { received = buffer; });
  worker.on('exit', (code) => setImmediate(() => {
    assert.equal(code, 0, `worker exited with ${code}`);
    assert.ok(received instanceof ArrayBuffer, 'worker must deliver an ArrayBuffer');
    assert.equal(received.byteLength, SIZE);
    const bytes = new Uint8Array(received);
    for (let i = 0; i < bytes.length; i += PAGE) assert.equal(bytes[i], FILL);
    console.log('all there');
  }));
} else if (isMainThread && process.argv.includes(UNTRANSFERABLE)) {
  const native = openTransport();
  const range = native.create_range(OWN_SIZE);
  assert.equal(range.byteLength, OWN_SIZE);
  new Uint8Array(range).fill(FILL);
  let marked = false;
  try {
    markAsUntransferable(range);
    marked = true;
  } catch {
    // Bun has markAsUntransferable, which throws.
  }
  const pool = new RangePool({ createRange: (size) => native.create_range(size), releaseRange: (buf) => native.release_range(buf) });
  if (marked) {
    const released = native.release_range(range);
    if (!released) {
      assert.equal(range.byteLength, OWN_SIZE);
      assert.equal(new Uint8Array(range)[0], FILL);
      assert.equal(new Uint8Array(range)[OWN_SIZE - 1], FILL);
      pool.retire(range);
      assert.equal(range.byteLength, OWN_SIZE);
    }
  } else {
    assert.equal(native.release_range(range), true);
  }
  native.close();
  console.log('marked intact');
}
