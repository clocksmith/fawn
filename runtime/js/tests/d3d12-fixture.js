// Helpers for tests that call the D3D12 driver through DRIVER.md, on the fake device or on a real one.
import assert from 'node:assert/strict';
import { createAdapter, openAdapter } from '../d3d12-adapter.js';
import { COMMAND as C, checkAdapter, checkDriver } from '../driver-contract.js';
import { createWGSLModule, reflectWGSL } from '../wgsl.js';
import { FakeD3D12 } from './d3d12-fake.js';

const USAGE = Object.freeze({ MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 0x10, VERTEX: 0x20, UNIFORM: 0x40, STORAGE: 0x80,
  INDIRECT: 0x100, QUERY_RESOLVE: 0x200 });
const GENERAL = USAGE.COPY_SRC | USAGE.COPY_DST | USAGE.INDEX | USAGE.VERTEX | USAGE.UNIFORM | USAGE.STORAGE | USAGE.INDIRECT;
const COMPUTE_PASS = Object.freeze({ label: '', timestampWrites: null });

/** Run `body(driver, fake)` on the fake device. */
async function withFake(body, features = []) {
  const fake = new FakeD3D12(), adapter = checkAdapter(createAdapter(fake, { dxcPath: 'C:\\dxcompiler.dll' }));
  const driver = checkDriver(adapter.openDevice({ features: new Set(features), limits: adapter.limits, onLost: (message) => { fake.lost = message; } }));
  await runAndClose(() => body(driver, fake), () => driver.close());
  assert.ok(fake.isClosed);
}

/** Run both. An error in `body` is the cause of one in `close`, so it is the one to report. */
async function runAndClose(body, close) {
  let failure = null;
  try { await body(); } catch (error) { failure = { error }; }
  try { await close(); } catch (error) { failure ??= { error }; }
  if (failure) throw failure.error;
}

/**
 * Run `body(driver)` on Windows. `adapterType` is `hardware` or `software`, which is WARP. `allowed` lists the numbers of
 * debug layer warnings that this body causes on purpose.
 */
async function withDevice(adapterType, body, { features = [], allowed = [] } = {}) {
  const adapter = openAdapter({ adapterType, isDebug: process.env.DOE_JS_D3D12_DEBUG === '1' });
  assert.ok(adapter, `no ${adapterType} D3D12 adapter that this driver supports`);
  checkAdapter(adapter);
  const driver = checkDriver(adapter.openDevice({ features: new Set(features), limits: adapter.limits, onLost: (message) => assert.fail(message) }));
  await runAndClose(() => body(driver, adapter), async () => {
    const messages = debugMessages(driver, allowed);
    await driver.close();
    if (messages.length) console.log(messages.join('\n')); // the cause of a failure is often here
    assert.deepEqual(messages, [], 'the debug layer reported errors');
  });
}

const SEVERITY_WARNING = 2;
// Warnings about things WebGPU allows: a clear value is only known in the pass, and a scissor may be empty.
const ALLOWED_WARNINGS = Object.freeze([820, 821, 695]);
/** Errors and other warnings of the debug layer. Empty when it is off. */
function debugMessages({ native, device }, allowed = []) {
  const text = new Uint8Array(4096), messages = [];
  for (let length; (length = native.message(device, text, text.length));) {
    const message = new TextDecoder().decode(text.subarray(0, Math.min(length, text.length)));
    const [severity, id] = message.split(/[/:]/, 2).map(Number); // corruption, error, warning, then information
    const isAllowed = severity === SEVERITY_WARNING && (ALLOWED_WARNINGS.includes(id) || allowed.includes(id));
    if (severity <= SEVERITY_WARNING && !isAllowed) messages.push(message);
  }
  return messages;
}

const createBuffer = (driver, size, usage = GENERAL) => driver.createBuffer({ label: '', size, usage, mappedAtCreation: false });
const submit = (driver, ...commands) => driver.submit([{ label: '', commands }]);

/** The bytes of a buffer, copied through one that can be mapped. */
async function readBytes(driver, buffer, length, offset = 0) {
  const target = createBuffer(driver, length, USAGE.MAP_READ | USAGE.COPY_DST);
  submit(driver, C.COPY_BUFFER_TO_BUFFER, buffer, offset, target, 0, length);
  await driver.mapBuffer(target, USAGE.MAP_READ, 0, length);
  const bytes = new Uint8Array(length);
  driver.readMapped(target, 0, bytes);
  driver.unmapBuffer(target);
  driver.destroyBuffer(target);
  return bytes;
}
const readWords = async (driver, buffer, count, offset = 0) => [...new Uint32Array((await readBytes(driver, buffer, count * 4, offset)).buffer)];

const bufferOf = (driver, words, usage) => {
  const buffer = createBuffer(driver, words.length * 4, usage);
  driver.writeBuffer(buffer, 0, new Uint8Array(Uint32Array.from(words).buffer));
  return buffer;
};
const createTexture = (driver, format, [width, height = 1, depthOrArrayLayers = 1], rest = {}) => driver.createTexture({ label: '',
  dimension: '2d', format, width, height, depthOrArrayLayers, mipLevelCount: 1, sampleCount: 1, usage: 0x7, viewFormats: [], ...rest });
const createView = (driver, texture, rest = {}) => driver.createTextureView(texture, { label: '', format: texture.format,
  dimension: texture.is3D ? '3d' : texture.slices > 1 ? '2d-array' : '2d', aspect: 'all', usage: 0x17, baseMipLevel: 0,
  mipLevelCount: texture.mipLevelCount, baseArrayLayer: 0, arrayLayerCount: texture.slices, swizzle: 'rgba', ...rest });

function wgslStage(module, stage, entryPoint, constants = Object.create(null)) {
  const description = { stage, module, entryPoint, constants };
  return { ...description, reflection: reflectWGSL(module, description) };
}

/** Layouts, group and pipeline for one compute entry point. Entries are `{ buffer, type, offset, size, isDynamic }`. */
function computeSetup(driver, code, entries, constants, features) {
  const module = createWGSLModule(code, { features });
  const layout = driver.createBindGroupLayout({ label: '', entries: entries.map(({ type = 'storage', isDynamic = false }, binding) =>
    ({ binding, visibility: 4, kind: 'buffer', type, hasDynamicOffset: isDynamic, minBindingSize: 0 })) });
  const pipelineLayout = driver.createPipelineLayout({ label: '', bindGroupLayouts: [layout], immediateSize: 0 });
  const pipeline = driver.createComputePipeline({ label: '', layout: pipelineLayout, compute: wgslStage(module, 'compute', 'main', constants) });
  const createGroup = (list = entries) => driver.createBindGroup({ label: '', layout, entries: list.map(({ buffer, offset = 0, size = buffer.size - offset }, binding) =>
    ({ binding, buffer, offset, size, sampler: null, view: null })) });
  return { layout, pipelineLayout, pipeline, createGroup, group: createGroup() };
}

const dispatch = (pipeline, group, [x, y = 1, z = 1] = [1], offsets = []) => [C.SET_COMPUTE_PIPELINE, pipeline, C.SET_BIND_GROUP, 0, group, offsets.length, ...offsets, C.DISPATCH, x, y, z];
const inPass = (...commands) => [C.BEGIN_COMPUTE_PASS, COMPUTE_PASS, ...commands, C.END_COMPUTE_PASS];

export { C, COMPUTE_PASS, GENERAL, USAGE, bufferOf, computeSetup, createBuffer, createTexture, createView, debugMessages, dispatch, inPass,
  readBytes, readWords, submit, wgslStage, withDevice, withFake };
