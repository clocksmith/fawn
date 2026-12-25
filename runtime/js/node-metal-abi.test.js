// Metal transport controls on a physical GPU. Build node-metal-abi.cpp as its header says, then:
//   DOE_JS_METAL_NODE_ABI=/absolute/doe_js_metal.node node --test node-metal-abi.test.js
//   DOE_JS_METAL_NODE_ABI=/absolute/doe_js_metal.node bun test ./node-metal-abi.test.js
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const abiPath = process.env.DOE_JS_METAL_NODE_ABI;
const run = abiPath && process.platform === 'darwin' ? test : test.skip;

const BUFFER_BYTES = 4096;
// Records of metal-stream-abi.m.
const END = 1, BLIT = 3, DISPATCH = 11, COPY_BUFFER = 34, FILL_BUFFER = 35;

function openMetal() {
  const metal = createRequire(import.meta.url)(abiPath).openTransport();
  const made = (handle) => { assert.notEqual(handle, 0, metal.error()); return handle; };
  const device = made(metal.device());
  return { metal, made, device, queue: made(metal.queue(device)), buffer: () => made(metal.buffer(device, BUFFER_BYTES, 0)) };
}

run('the first native write into a small new typed array is kept', () => {
  const { metal, device, buffer } = openMetal();
  const source = buffer();
  assert.equal(metal.write(source, 0, new Uint8Array(BUFFER_BYTES).fill(7), BUFFER_BYTES), 0);
  // Bun stores arrays up to about a thousand bytes inline until something asks for their ArrayBuffer.
  for (const size of [1, 16, 64, 1000, BUFFER_BYTES]) {
    const target = new Uint8Array(size);
    assert.equal(metal.read(source, 0, target, size), 0);
    assert.ok(target.every((byte) => byte === 7), `${size} bytes`);
  }
  const clocks = new Float64Array(2);
  assert.equal(metal.device_clocks(device, clocks), 0);
  assert.ok(clocks[0] > 0 && clocks[1] > 0);
  metal.close();
});

run('one stream fills, copies and wakes once', async () => {
  const { metal, queue, buffer } = openMetal();
  const source = buffer(), target = buffer();
  let wakes = 0, wake;
  const woken = new Promise((resolve) => { wake = resolve; });
  metal.on_wake(() => { wakes++; wake(); });
  const words = Uint32Array.of(BLIT, 0, 0, 0, FILL_BUFFER, source, 0, 0, 64, 0, 0xa5,
    COPY_BUFFER, source, 0, 0, target, 16, 0, 32, 0, END);
  assert.equal(metal.submit(queue, words, words.length, 1), 0, metal.error());
  const waits = metal.arm(1) === 0;
  if (waits) { metal.hold(1); await woken; metal.hold(0); }
  assert.equal(wakes, waits ? 1 : 0);
  assert.equal(metal.completed(), 1);
  assert.equal(metal.failed(new Uint8Array(256), 256), 0);
  const bytes = new Uint8Array(64);
  metal.read(target, 0, bytes, 64);
  assert.deepEqual([...bytes], Array.from({ length: 64 }, (_, i) => (i >= 16 && i < 48 ? 0xa5 : 0)));
  metal.close();
});

run('Metal compiles jobs on its own threads and reports what it refuses', async () => {
  const { metal, device } = openMetal(), encoder = new TextEncoder();
  let wake;
  metal.on_wake(() => wake?.());
  const begin = (source, name, withPipeline) => {
    const text = encoder.encode(source), entry = encoder.encode(name);
    const job = metal.compute_later(device, text, text.length, entry, entry.length, withPipeline);
    assert.notEqual(job, 0, metal.error());
    return job;
  };
  const source = 'kernel void one(device uint *a [[buffer(0)]]) { a[0] = 1; }', words = new Uint32Array(5);
  const jobs = [begin(source, 'one', 1), begin(source, 'one', 0), begin(source, 'two', 1), begin('kernel void one(', 'one', 1)];
  metal.hold(1);
  while (jobs.some((job) => !metal.job_ended(job))) await new Promise((resolve) => { wake = resolve; });
  metal.hold(0);
  assert.equal(metal.job_result(jobs[0], words), 0, metal.error());
  const [code, pipeline, ...limits] = words;
  assert.ok(code && pipeline && limits[0] >= limits[1] && limits[1] > 0, `${words}`);
  assert.equal(metal.compute_pipeline(device, pipeline, new Uint32Array(3)), 0, 'a pipeline is no function');
  assert.notEqual(metal.compute_pipeline(device, code, new Uint32Array(3)), 0, metal.error());
  assert.equal(metal.job_result(jobs[1], words), 0, metal.error());
  assert.ok(words[0] && !words[1]);
  assert.equal(metal.job_result(jobs[2], words), -1);
  assert.match(metal.error(), /shader function/);
  assert.equal(metal.job_result(jobs[3], words), -1);
  assert.match(metal.error(), /shader library.*error/s);
  assert.equal(metal.job_result(jobs[0], words), -1, 'a result is taken once');
  assert.equal(metal.job_result(begin(`${source} // waits`, 'one', 1), words), 0, metal.error());
  assert.equal(metal.release(begin(`${source} // released`, 'one', 1)), 0);
  begin(`${source} // left open`, 'one', 1);
  metal.close();
});

run('stale handles, wrong kinds, bad records and short arrays are refused', () => {
  const { metal, device, queue, buffer } = openMetal();
  const kept = buffer(), released = buffer();
  const submit = (...words) => metal.submit(queue, Uint32Array.from(words), words.length, 1);
  assert.equal(metal.release(released), 0);
  const reused = buffer();
  assert.notEqual(reused, released, 'a reused slot has a new generation');
  for (const bad of [released, device, 0]) {
    assert.equal(submit(BLIT, 0, 0, 0, FILL_BUFFER, bad, 0, 0, 4, 0, 1, END), -1);
    assert.match(metal.error(), /invalid record/);
  }
  assert.equal(submit(DISPATCH, 1, 1, 1, 1, 1, 1), -1, 'no compute encoder is open');
  assert.equal(submit(BLIT, 0, 0, 0), -1, 'the encoder never ends');
  assert.equal(submit(BLIT, 0, 0, 0, FILL_BUFFER, kept), -1, 'the record is cut short');
  assert.throws(() => metal.read(kept, 0, new Uint8Array(4), 8), { code: 'DOE_JS_ABI' });
  assert.throws(() => metal.read(kept, 0, new Uint16Array(8), 8), { code: 'DOE_JS_ABI' });
  assert.equal(metal.read(kept, BUFFER_BYTES - 4, new Uint8Array(8), 8), -1, 'outside the buffer');
  metal.close();
  assert.throws(() => metal.completed(), { code: 'DOE_JS_ABI' });
});
