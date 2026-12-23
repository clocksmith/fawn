// Helpers for driver tests that call DRIVER.md directly on a physical GPU.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMAND as C, checkAdapter, checkDriver } from '../driver-contract.js';
import { openAdapter } from '../metal-adapter.js';
import { reflectWGSL } from '../wgsl.js';

const MAP_READ = 1;
const ALL_BUFFER_USAGE = 0x1 | 0x4 | 0x8 | 0x80 | 0x100;
const COMPUTE = 4;
const COMPUTE_PASS = Object.freeze({ label: '', timestampWrites: null });
const run = process.env.DOE_JS_METAL_NODE_ABI && process.platform === 'darwin' ? test : test.skip;

async function withDriver(body, features = []) {
  const adapter = checkAdapter(openAdapter());
  const driver = checkDriver(adapter.openDevice({ features: new Set(features), limits: adapter.limits,
    onLost: (message) => assert.fail(message) }));
  try { await body(driver); } finally { await driver.close(); }
}

const createBuffer = (driver, size) => driver.createBuffer({ label: '', size, usage: ALL_BUFFER_USAGE, mappedAtCreation: false });
const submit = (driver, ...commands) => driver.submit([{ label: '', commands }]);

async function readBytes(driver, buffer, length) {
  await driver.mapBuffer(buffer, MAP_READ, 0, length);
  const bytes = new Uint8Array(length);
  driver.readMapped(buffer, 0, bytes);
  driver.unmapBuffer(buffer);
  return bytes;
}

const createTexture = (driver, format, [width, height = 1, depthOrArrayLayers = 1], rest = {}) => driver.createTexture({ label: '',
  dimension: '2d', format, width, height, depthOrArrayLayers, mipLevelCount: 1, sampleCount: 1, usage: 0x1f, viewFormats: [], ...rest });
const createView = (driver, texture, rest = {}) => driver.createTextureView(texture, { label: '', format: texture.format,
  dimension: texture.is3D ? '3d' : texture.slices > 1 ? '2d-array' : '2d', aspect: 'all', usage: 0x1f, baseMipLevel: 0,
  mipLevelCount: texture.mipLevelCount, baseArrayLayer: 0, arrayLayerCount: texture.slices, swizzle: 'rgba', ...rest });
const createSampler = (driver, rest = {}) => driver.createSampler({ label: '', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
  addressModeW: 'clamp-to-edge', magFilter: 'nearest', minFilter: 'nearest', mipmapFilter: 'nearest', lodMinClamp: 0, lodMaxClamp: 32,
  compare: null, maxAnisotropy: 1, ...rest });

/**
 * Run one workgroup of hand-written Metal. The WGSL compiler has no textures yet, so these tests check the driver and
 * not the compiler. Entries are `{ kind, buffer | view | sampler }`, and slots count each kind from zero.
 */
function runMetal(driver, body, entries, { workgroupSize = [1, 1, 1], passes = 1 } = {}) {
  const layout = driver.createBindGroupLayout({ label: '', entries: entries.map(({ kind, type = 'storage' }, binding) =>
    ({ binding, visibility: COMPUTE, kind, type, hasDynamicOffset: false })) });
  const code = driver.functions.compile(`#include <metal_stdlib>\nusing namespace metal;\nkernel void doe_main(${body}`, 'doe_main');
  const handle = driver.native.compute_pipeline(driver.device, code, new Uint32Array(3));
  assert.notEqual(handle, 0, driver.native.error());
  const pipeline = { handle, workgroupSize, usesBufferSizes: false,
    layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: [layout], immediateSize: 0 }) };
  const group = driver.createBindGroup({ label: '', layout, entries: entries.map(({ buffer = null, view = null, sampler = null }, binding) =>
    ({ binding, buffer, offset: 0, size: buffer?.size ?? 0, view, sampler })) });
  const pass = [C.BEGIN_COMPUTE_PASS, COMPUTE_PASS, C.SET_COMPUTE_PIPELINE, pipeline, C.SET_BIND_GROUP, 0, group, 0,
    C.DISPATCH, 1, 1, 1, C.END_COMPUTE_PASS];
  submit(driver, ...Array(passes).fill(pass).flat());
}

/** A shader stage of DRIVER.md for one entry point of a WGSL module. */
function wgslStage(module, stage, entryPoint) {
  const description = { stage, module, entryPoint, constants: Object.create(null) };
  return { ...description, reflection: reflectWGSL(module, description) };
}

export { C, COMPUTE_PASS, createBuffer, createSampler, createTexture, createView, readBytes, run, runMetal, submit, wgslStage, withDriver };
