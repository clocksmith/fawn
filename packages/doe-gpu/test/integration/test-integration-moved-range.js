#!/usr/bin/env node
// A mapped range refuses transfer(). An app that takes the method from the prototype still moves the memory, and can
// send it to another thread. The bytes are then the app's: they stay readable after the thread that mapped the buffer has ended.

import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const SIZES = [64 << 10, 256 << 10, 4 << 20]; // Large ranges may have pages of their own.
const VALUE = 7;

if (typeof ArrayBuffer.prototype.transfer !== 'function') {
  if (isMainThread) console.log('skip: this host cannot move an ArrayBuffer');
  process.exit(0);
}

const device = await requestNativeDeviceOrSkip('moved range');
if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url));
  const received = [];
  worker.on('message', (memory) => received.push(memory));
  await new Promise((resolve, reject) => { worker.once('exit', resolve); worker.once('error', reject); });
  assert.deepEqual(received.map(({ byteLength }) => byteLength), SIZES);
  for (const memory of received) assert.ok(new Uint8Array(memory).every((byte) => byte === VALUE), `${memory.byteLength} bytes`);
  device.destroy();
  console.log('ok: moved ranges outlive the thread that mapped them');
} else {
  for (const size of SIZES) {
    const buffer = device.createBuffer({ size, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
    const range = buffer.getMappedRange();
    new Uint8Array(range).fill(VALUE);
    const memory = ArrayBuffer.prototype.transfer.call(range);
    parentPort.postMessage(memory, [memory]);
  }
  parentPort.close();
}
