#!/usr/bin/env node
// An uncaptured error is written to the console with its whole message, once,
// after the uncapturederror event. A listener that calls preventDefault()
// keeps it off the console, and so does an error scope
// (https://gpuweb.github.io/gpuweb/#abstract-opdef-dispatch-error).

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('uncaptured console');
const { GPUBufferUsage } = globalThis;
const badBuffer = () => device.createBuffer({ size: 16, usage: 0 });

const lines = [];
const warn = console.warn;
console.warn = (...parts) => { lines.push(parts.join(' ')); };

/** What `action` writes to the console by the time queue work is awaited. */
async function written(action) {
  lines.length = 0;
  action();
  assert.deepEqual(lines, [], 'nothing is written inside the call');
  await device.queue.onSubmittedWorkDone();
  return [...lines];
}

try {
  device.pushErrorScope('validation');
  badBuffer();
  const { message } = await device.popErrorScope();
  const expected = [`WebGPU uncaptured validation error: ${message}`];
  assert.deepEqual(lines, [], 'an error scope keeps the error off the console');
  assert.deepEqual(await written(badBuffer), expected, 'nobody listens');

  const order = [];
  const listener = () => { order.push(lines.length); };
  device.addEventListener('uncapturederror', listener);
  assert.deepEqual(await written(badBuffer), expected, 'a listener alone does not silence it');
  assert.deepEqual(order, [0], 'the event comes before the console line');
  device.removeEventListener('uncapturederror', listener);

  device.onuncapturederror = (event) => event.preventDefault();
  assert.deepEqual(await written(badBuffer), [], 'preventDefault() silences it');
  device.onuncapturederror = null;

  const [shaderLine, ...rest] = await written(() => device.createShaderModule({ code: 'not a shader' }));
  assert.match(shaderLine, /^WebGPU uncaptured validation error: ./, 'an error in the shader');
  assert.deepEqual(rest, []);

  const buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
  assert.deepEqual(await written(() => device.queue.writeBuffer(buffer, 0, new Uint8Array(16))), [], 'valid work writes nothing');
} finally {
  console.warn = warn;
}
device.destroy();
console.log('ok: uncaptured errors reach the console once unless a listener prevents it');
