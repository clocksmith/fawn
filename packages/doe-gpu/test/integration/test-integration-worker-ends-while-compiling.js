#!/usr/bin/env node
// The end of a worker thread is not the end of the program: pipelines that the main thread requests meanwhile and
// afterwards come as fast as before, while the program's own end still waits for what is being compiled.

import assert from 'node:assert/strict';
import { Worker, isMainThread } from 'node:worker_threads';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const ROUNDS = 3;
const BATCH = 6;
const LIMIT_MS = 700; // A batch takes some 10 ms. Holding pipelines back for the end of a program takes 1 s.

let made = 0;
/** Milliseconds until a few new pipelines are there. */
async function batch(device) {
  const start = performance.now();
  await Promise.all(Array.from({ length: BATCH }, () => {
    made += 1;
    const code = `@group(0) @binding(0) var<storage, read_write> words: array<u32>;
      @compute @workgroup_size(1) fn main() { words[0] = ${made}u; }`;
    return device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code }) } });
  }));
  return performance.now() - start;
}

const device = await requestNativeDeviceOrSkip('worker ends while compiling');
await batch(device);
if (isMainThread) {
  const slowest = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    let isEnded = false, longest = 0;
    const worker = new Worker(new URL(import.meta.url));
    const ended = new Promise((resolve, reject) => { worker.once('error', reject); worker.once('exit', resolve); });
    void ended.finally(() => { isEnded = true; }).catch(() => {});
    while (!isEnded) longest = Math.max(longest, await batch(device));
    await ended;
    slowest.push(Math.max(longest, await batch(device)));
  }
  // The computer may be busy with something else in one round, but not in all of them.
  assert.ok(Math.min(...slowest) < LIMIT_MS, `the slowest batches took ${slowest.map(Math.round)} ms`);
  device.destroy();
  console.log(`ok: pipelines came while ${ROUNDS} workers ended`);
}
