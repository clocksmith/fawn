// Opens a device through provider.js for tests of the shared WebGPU frontend, on whichever backend this machine or
// DOE_JS_BACKEND and DOE_JS_ADAPTER_TYPE select. Build the library first: node build-host-library.js
import assert from 'node:assert/strict';
import { createGPUObject } from '../gpu-adapter.js';
import { GPUBufferUsage, GPUMapMode } from '../gpu-constants.js';
import { createGPU, resolveHost } from '../provider.js';
import { testUnless } from './test-unless.js';

process.env.DOE_SHADER_CACHE_DIR ??= ''; // tests do not fill the user's own shader cache
const { MAP_READ, COPY_DST } = GPUBufferUsage;
const ROW_BYTES = 256;

/** Why these tests cannot run here, or false. */
function skipReason() {
  try {
    resolveHost();
    return false;
  } catch (error) {
    return error.message;
  }
}

/** Why these tests cannot run here, or what `explain(adapter, device)` says a device here cannot do, or false. */
async function skipReasonOf(explain) {
  const missing = skipReason();
  if (missing) return missing;
  const adapter = await createGPU().requestAdapter();
  assert.notEqual(adapter, null);
  const device = await adapter.requestDevice();
  try {
    return explain(adapter, device);
  } finally {
    device.destroy();
  }
}

/** A GPU on this machine's real driver, after `change(driver, options)` replaced some of its methods or traits. */
function gpuWithDriver(change) {
  const { module, libraryPath, adapterType } = resolveHost();
  return createGPUObject(async () => {
    const { openAdapter } = await import(`../${module}`);
    const adapter = await openAdapter({ abiPath: libraryPath, adapterType });
    const openDevice = async options => {
      const driver = await adapter.openDevice(options);
      change(driver, options);
      return driver;
    };
    return { ...adapter, openDevice };
  }, new Set());
}

/** A test that gets its own device, unless there is a reason to skip it. An unexpected uncaptured error fails it. */
function deviceTest(name, body, descriptor, { allowsUncaptured = false, unless = skipReason() } = {}) {
  testUnless(unless)(name, async () => {
    const adapter = await createGPU().requestAdapter();
    assert.notEqual(adapter, null);
    const device = await adapter.requestDevice(descriptor);
    const uncaptured = [];
    device.addEventListener('uncapturederror', event => {
      event.preventDefault();
      uncaptured.push(event.error.message);
    });
    try {
      await body(device);
      await device.queue.onSubmittedWorkDone();
      await new Promise(resolve => { setImmediate(resolve); }); // uncaptured errors arrive in a task of their own
      if (!allowsUncaptured) assert.deepEqual(uncaptured, []);
    } finally {
      device.destroy();
    }
  });
}

/** The message of the validation error `action` causes, or null. */
async function validationError(device, action) {
  device.pushErrorScope('validation');
  await action();
  return (await device.popErrorScope())?.message ?? null;
}

function submit(device, record) {
  const encoder = device.createCommandEncoder();
  record(encoder);
  device.queue.submit([encoder.finish()]);
}

async function readBytes(device, size, record) {
  const staging = device.createBuffer({ size, usage: MAP_READ | COPY_DST });
  submit(device, encoder => record(encoder, staging));
  await staging.mapAsync(GPUMapMode.READ);
  const bytes = staging.getMappedRange().slice(0);
  staging.destroy();
  return bytes;
}

const readWords = async (device, buffer, size = buffer.size) =>
  [...new Uint32Array(await readBytes(device, size, (encoder, staging) => encoder.copyBufferToBuffer(
    buffer, 0, staging, 0, size,
  )))];

/** All pixels of a four-byte-per-texel texture, as `(x, y) => [four bytes]`. */
async function readPixels(device, texture) {
  const { width, height } = texture;
  const bytes = new Uint8Array(await readBytes(device, ROW_BYTES * height, (encoder, buffer) =>
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: ROW_BYTES }, [width, height])));
  return (x, y) => [...bytes.subarray(y * ROW_BYTES + x * 4, y * ROW_BYTES + x * 4 + 4)];
}

export { deviceTest, gpuWithDriver, readPixels, readWords, skipReason, skipReasonOf, submit, validationError };
