#!/usr/bin/env node

import assert from 'node:assert/strict';

import {
  createFullSurfaceClasses,
  GPUDeviceLostInfo,
  resolveDeviceLost,
} from '../../src/vendor/webgpu/shared/full-surface.js';
import { releaseOwnedResource } from '../../src/vendor/webgpu/shared/resource-lifecycle.js';
import { globals } from '../../src/vendor/webgpu/webgpu-constants.js';
import { releaseEntry } from '../../src/compute-program-residency.js';

function createTestDevice(backendOverrides = {}, extraGlobals = {}) {
  const backend = {
    deviceGetQueue() {
      return { kind: 'queue' };
    },
    deviceDestroy() {},
    queueHasPendingSubmissions() {
      return false;
    },
    queueMarkSubmittedWorkDone() {},
    ...backendOverrides,
  };
  const { DoeGPUDevice } = createFullSurfaceClasses({
    globals: extraGlobals,
    backend,
    encoderClasses: {},
  });
  return new DoeGPUDevice({ kind: 'device' }, { kind: 'instance' });
}

async function assertRejectsOperationError(promise) {
  await assert.rejects(
    promise,
    (error) => error?.name === 'OperationError',
  );
}

{
  let complete;
  let waits = 0;
  const device = createTestDevice({
    queueHasPendingSubmissions() { return true; },
    queueOnSubmittedWorkDone() {
      waits += 1;
      return new Promise(resolve => { complete = resolve; });
    },
    queueMarkSubmittedWorkDone() {
      assert.fail('completion must not touch a destroyed queue');
    },
  });
  const order = [];
  const pending = device.queue.onSubmittedWorkDone().then(() => order.push('before'));
  device.destroy();
  const after = device.queue.onSubmittedWorkDone().then(() => order.push('after'));
  await Promise.resolve();
  assert.deepEqual(order, []);
  complete();
  await Promise.all([pending, after]);
  assert.deepEqual(order, ['before', 'after']);
  assert.equal(waits, 1);
  // WebGPU: a lost device's queue operations do nothing and never throw.
  assert.equal(device.queue.submit([]), undefined);
  assert.equal(await device.popErrorScope(), null);
}

{
  const failure = new Error('completion failed on live device');
  const device = createTestDevice({
    queueHasPendingSubmissions() { return true; },
    queueOnSubmittedWorkDone() { return Promise.reject(failure); },
  });
  await assert.rejects(device.queue.onSubmittedWorkDone(), error => error === failure);
  device.destroy();
  // Once the device is gone its queue is inert: the earlier failure is not reported again.
  assert.equal(await device.queue.onSubmittedWorkDone(), undefined);
  assert.equal(await device.queue.onSubmittedWorkDone(), undefined);
}

{
  // A provider fails the work of a lost device before its report of the loss arrives, in the next turn of the event loop.
  const failure = new Error('the device was lost');
  const failByLoss = () => {
    setImmediate(() => resolveDeviceLost(device));
    return Promise.reject(failure);
  };
  const device = createTestDevice({
    queueHasPendingSubmissions() { return true; },
    queueOnSubmittedWorkDone: failByLoss,
    bufferMapAsync: failByLoss,
    deviceLimits() { return { maxBufferSize: 1024 }; },
    deviceCreateBuffer() { return { kind: 'buffer' }; },
  }, { GPUBufferUsage: { MAP_READ: 1, COPY_DST: 8 }, GPUMapMode: { READ: 1, WRITE: 2 } });
  const order = [];
  const note = (name, promise) => promise.then(() => order.push(name), error => order.push(`${name}: ${error.name}`));
  const buffer = device.createBuffer({ size: 16, usage: 9 });
  await Promise.all([
    note('first wait', device.queue.onSubmittedWorkDone()),
    note('map', buffer.mapAsync(1)),
    note('second wait', device.queue.onSubmittedWorkDone()),
  ]);
  assert.deepEqual(order.filter(name => name.includes('wait')), ['first wait', 'second wait']);
  assert.ok(order.indexOf('map: AbortError') < order.indexOf('second wait') && order.includes('map: AbortError'), String(order));
  assert.equal(buffer.mapState, 'unmapped');
}

{
  let destroyed = 0;
  const handlers = [];
  const device = createTestDevice({
    deviceDestroy() {
      destroyed += 1;
    },
    deviceGetOnUncapturedError(wrapper) {
      return wrapper._onuncapturederror;
    },
    deviceSetOnUncapturedError(_wrapper, _native, handler) {
      handlers.push(handler);
    },
  });

  const lostBeforeDestroy = device.lost;
  assert.equal(lostBeforeDestroy, device.lost);
  const handler = () => {};
  device.onuncapturederror = handler;
  assert.equal(device.onuncapturederror, handler);

  device.destroy();
  assert.equal(destroyed, 1);
  assert.equal(device.lost, lostBeforeDestroy);
  device.onuncapturederror = null;
  assert.equal(device.onuncapturederror, null);
  assert.deepEqual(handlers, [handler]);

  const lostInfo = await lostBeforeDestroy;
  assert.ok(lostInfo instanceof GPUDeviceLostInfo);
  assert.equal(lostInfo.reason, 'destroyed');
  assert.equal(await device.lost, lostInfo);
}

{
  const calls = [];
  const device = createTestDevice({
    devicePushErrorScope(_device, _native, filter, encodedFilter) {
      calls.push(['push', filter, encodedFilter]);
    },
    devicePopErrorScope() {
      calls.push(['pop']);
      return Promise.resolve(null);
    },
  });

  await assertRejectsOperationError(device.popErrorScope());
  device.pushErrorScope('validation');
  assert.equal(await device.popErrorScope(), null);
  await assertRejectsOperationError(device.popErrorScope());
  assert.deepEqual(calls, [
    ['push', 'validation', 1],
    ['pop'],
  ]);
}

{
  let viewDescriptor = null;
  const device = createTestDevice({
    deviceFeatures() {
      return new Set();
    },
    deviceCreateTexture() {
      return { kind: 'texture' };
    },
    textureCreateView(_texture, _native, descriptor) {
      viewDescriptor = descriptor;
      return { kind: 'texture-view' };
    },
  });
  const texture = device.createTexture({
    size: { width: 8, height: 4, depthOrArrayLayers: 3 },
    dimension: '3d',
    format: 'rgba8unorm',
    usage: 4,
  });

  texture.createView();

  assert.equal(viewDescriptor.dimension, '3d');
  assert.equal(viewDescriptor.baseArrayLayer, 0);
  assert.equal(viewDescriptor.arrayLayerCount, 1);
}

{
  const released = [];
  const backend = {
    computePipelineRelease: (native) => released.push(native),
    bindGroupLayoutRelease: (native) => released.push(native),
    bindGroupRelease: (native) => released.push(native),
    pipelineLayoutRelease: (native) => released.push(native),
  };
  const classes = createFullSurfaceClasses({ globals: {}, backend, encoderClasses: {} });
  for (const name of ['DoeGPUComputePipeline', 'DoeGPUBindGroupLayout', 'DoeGPUBindGroup', 'DoeGPUPipelineLayout']) {
    const native = { name };
    const resource = new classes[name](native, {});
    const entry = { value: resource, refs: 2 };
    releaseEntry(entry);
    assert.equal(resource._native, native, 'a replacement program still owns the shared resource');
    assert(!released.includes(native));
    releaseEntry(entry);
    assert.equal(resource._native, null);
    releaseOwnedResource(resource);
    assert.equal(released.filter((value) => value === native).length, 1);
  }
}

// getBindGroupLayout() hands out an object of its own for the layout the pipeline keeps: releasing it must
// leave that layout alone, and releasing the pipeline must release the layout once.
{
  const released = [];
  const backend = {
    computePipelineRelease: (native) => released.push(native),
    bindGroupLayoutRelease: (native) => released.push(native),
    computePipelineGetBindGroupLayout: (pipeline, _index, classes) => new classes.DoeGPUBindGroupLayout('layout', pipeline._device),
  };
  const classes = createFullSurfaceClasses({ globals: {}, backend, encoderClasses: {} });
  const pipeline = new classes.DoeGPUComputePipeline('pipeline', {});
  const first = pipeline.getBindGroupLayout(0);
  const second = pipeline.getBindGroupLayout(0);
  releaseOwnedResource(first);
  assert.deepEqual(released, []);
  assert.equal(second._native, 'layout');
  releaseOwnedResource(pipeline);
  releaseOwnedResource(second);
  assert.deepEqual(released, ['pipeline', 'layout']);
}

// A small buffer bind can use the flat ABI. A sized range must retain its size.
{
  const flat = [];
  const general = [];
  const device = createTestDevice({
    deviceCreateBufferBindGroupFlat4(_device, layout, count, binding, buffer, offset) {
      flat.push({ layout, count, binding, buffer, offset });
      return 'flat-group';
    },
    deviceCreateBindGroup(_device, layout, entries) {
      general.push({ layout, entry: entries[0] });
      return 'sized-group';
    },
  });
  const layout = { _native: 'layout' };
  const buffer = { _native: 'buffer' };
  function bind(range) {
    return device.createBindGroup({ layout, entries: [{ binding: 2, resource: { buffer, ...range } }] });
  }
  bind({ offset: 256 });
  bind({ offset: 256, size: 16 });
  assert.deepEqual(flat, [{ layout: 'layout', count: 1, binding: 2, buffer: 'buffer', offset: 256 }]);
  assert.equal(general.length, 1);
  assert.equal(general[0].layout, 'layout');
  const { binding, buffer: nativeBuffer, offset, size } = general[0].entry;
  assert.deepEqual([binding, nativeBuffer, offset, size], [2, 'buffer', 256, 16]);
  device.destroy();
}

{
  // GPUBuffer.destroy() cancels pending mappings before destroying native buffer.
  const order = [];
  let nativeMapStateDuringDestroy = null;
  let finishMap;
  const bufferGlobals = { GPUMapMode: { READ: 1, WRITE: 2 }, GPUBufferUsage: { MAP_READ: 1, COPY_DST: 8 } };
  const device = createTestDevice({
    deviceLimits() { return { maxBufferSize: 1024 }; },
    deviceCreateBuffer() { return { kind: 'buffer' }; },
    bufferMapAsync() {
      order.push('mapAsync');
      return new Promise((resolve) => { finishMap = resolve; });
    },
    bufferDestroy() {
      nativeMapStateDuringDestroy = buffer.mapState;
      order.push('bufferDestroy');
    },
  }, bufferGlobals);
  const buffer = device.createBuffer({ size: 16, usage: 0x09 });
  const mapping = buffer.mapAsync(1);
  buffer.destroy();
  finishMap();
  await assert.rejects(mapping, (error) => error?.name === 'AbortError');
  assert.equal(nativeMapStateDuringDestroy, 'unmapped');
  assert.deepEqual(order, ['mapAsync', 'bufferDestroy']);
  device.destroy();
}

{
  // Cancelled mapAsync unmaps native handle and settles state if native resolution fails.
  const unmapped = [];
  let resolveNativeMap;
  const bufferGlobals = { GPUMapMode: { READ: 1, WRITE: 2 }, GPUBufferUsage: { MAP_READ: 1, COPY_DST: 8 } };
  const device = createTestDevice({
    deviceLimits() { return { maxBufferSize: 1024 }; },
    deviceCreateBuffer() { return { kind: 'buffer' }; },
    bufferMapAsync() {
      return new Promise((resolve) => { resolveNativeMap = resolve; });
    },
    bufferUnmap(native) {
      unmapped.push(native);
    },
    bufferDestroy() {},
  }, bufferGlobals);
  const buffer = device.createBuffer({ size: 16, usage: 0x09 });
  const mapping = buffer.mapAsync(1);
  device.destroy();
  // Rejection and unmapped state happen immediately on device.destroy(), even before native settles.
  await assert.rejects(mapping, (error) => error?.name === 'AbortError');
  assert.equal(buffer.mapState, 'unmapped');
  resolveNativeMap();
  await Promise.resolve();
  assert.equal(unmapped.length, 1);
}

{
  // uncapturederror events are cancelable so event.preventDefault() works.
  const device = createTestDevice();
  const events = [];
  device.addEventListener('uncapturederror', (event) => {
    assert.equal(event.cancelable, true);
    event.preventDefault();
    assert.equal(event.defaultPrevented, true);
    events.push(event.error);
  });
  device._reportValidationError('synthetic validation error');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(events.length, 1);
  device.destroy();
}

{
  // A provider error raised by a creation names the call: an uncaptured one has no stack to show it.
  let mark = 1;
  const errors = [];
  const device = createTestDevice({
    providerErrorMark() { return mark; },
    deviceTakeProviderErrors() { return errors.splice(0); },
    deviceCreateSampler() {
      mark += 1;
      errors.push(Object.assign(new Error('unsupported filter'), { type: 'validation' }));
      return null;
    },
  });
  device._providerErrorLog = true;
  device._providerErrorSeen = mark;
  device.pushErrorScope('validation');
  assert.equal(device.createSampler()._invalid, true);
  assert.equal((await device.popErrorScope()).message, 'GPUDevice.createSampler: unsupported filter');
  device.destroy();
}

{
  // _collectErrors restores outer _errorCollection and preserves primary errors.
  let mark = 1;
  const device = createTestDevice({
    providerErrorMark() { return mark; },
    deviceTakeProviderErrors() { throw new Error('secondary drain error'); },
  });
  device._providerErrorLog = true;
  device._providerErrorSeen = 1;
  const outer = [{ filter: 'validation', error: { type: 'validation', message: 'outer' } }];
  device._errorCollection = outer;
  const primary = new Error('primary run error');
  assert.throws(() => device._collectErrors(() => {
    mark = 2;
    throw primary;
  }), (error) => error === primary);
  assert.equal(device._errorCollection, outer);
  device.destroy();
}

{
  // unmap(), destroy() and GPUDevice.destroy() detach the ranges getMappedRange returned and still
  // release the buffer. This must hold on the oldest supported Node, which has no ArrayBuffer.transfer.
  const calls = [];
  const mappableBackend = {
    deviceLimits() { return { maxBufferSize: 1 << 28 }; },
    deviceCreateBuffer() { return { kind: 'buffer' }; },
    bufferMarkMappedAtCreation(buffer) { buffer._mapMode = 2; },
    bufferGetMappedRange(_wrapper, _native, _offset, size) { return new ArrayBuffer(size); },
    bufferUnmap() { calls.push('unmap'); },
    bufferDestroy() { calls.push('destroy'); },
    deviceDestroy() { calls.push('deviceDestroy'); },
  };
  const mapped = device => {
    const buffer = device.createBuffer({ size: 16, usage: globals.GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
    return { buffer, range: buffer.getMappedRange() };
  };

  const device = createTestDevice(mappableBackend, globals);
  const unmapped = mapped(device);
  unmapped.buffer.unmap();
  assert.equal(unmapped.range.byteLength, 0, 'unmap detaches the returned range');
  assert.equal(unmapped.buffer.mapState, 'unmapped');
  unmapped.buffer.unmap();
  unmapped.buffer.destroy();

  const destroyedWhileMapped = mapped(device);
  destroyedWhileMapped.buffer.destroy();
  assert.equal(destroyedWhileMapped.range.byteLength, 0, 'destroy detaches the returned range');
  assert.deepEqual(calls.filter(call => call === 'destroy'), ['destroy', 'destroy']);

  const outlived = mapped(device);
  device.destroy();
  assert.equal(outlived.range.byteLength, 0, 'device destroy detaches the returned range');
  assert.ok(calls.includes('deviceDestroy'));
}

{
  // A lost device can still return a host mapping. Destroying the buffer ends it.
  const device = createTestDevice({ deviceLimits: () => ({ maxBufferSize: 16 }) }, globals);
  resolveDeviceLost(device);
  const buffer = device.createBuffer({ size: 16, usage: globals.GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
  const range = buffer.getMappedRange(0, 8);
  assert.equal(range.byteLength, 8);
  buffer.destroy();
  assert.equal(range.byteLength, 0);
  assert.equal(buffer.mapState, 'unmapped');
  assert.throws(() => buffer.getMappedRange(8, 8), { name: 'OperationError' });
  device.destroy();
}

{
  // An over-limit mapping lives on the host even before the first range is requested.
  const releases = [];
  const standIn = {};
  const device = createTestDevice({
    deviceLimits: () => ({ maxBufferSize: 16 }),
    deviceCreateBuffer: () => standIn,
    bufferGetMapState: () => 'unmapped',
    bufferRelease(native) { releases.push(native); },
  }, globals);
  device.pushErrorScope('validation');
  const buffer = device.createBuffer({ size: 32, usage: globals.GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
  assert.equal((await device.popErrorScope()).name, 'GPUValidationError');
  assert.equal(buffer.mapState, 'mapped');
  device.destroy();
  assert.equal(buffer.mapState, 'unmapped');
  assert.throws(() => buffer.getMappedRange(0, 4), { name: 'OperationError' });
  assert.equal(releases.length, 1);
  assert.equal(releases[0], standIn);
}

// Run with node --expose-gc to check the lifetime of a host range after its wrapper is gone.
if (typeof globalThis.gc === 'function') {
  const turn = () => new Promise(resolve => setImmediate(resolve));
  for (const lost of [false, true]) {
    let releases = 0;
    const device = createTestDevice({
      deviceLimits: () => ({ maxBufferSize: 16 }),
      deviceCreateBuffer: () => ({}),
      bufferRelease() { releases++; },
    }, globals);
    if (lost) resolveDeviceLost(device);
    else device.pushErrorScope('validation');
    function map() {
      const buffer = device.createBuffer({
        size: lost ? 16 : 32, usage: globals.GPUBufferUsage.COPY_SRC, mappedAtCreation: true,
      });
      return { ref: new WeakRef(buffer), range: buffer.getMappedRange(0, 4) };
    }
    const { ref, range } = map();
    if (!lost) assert.equal((await device.popErrorScope()).name, 'GPUValidationError');
    const expected = lost ? 0 : 1;
    for (let attempt = 0; attempt < 12; attempt++) {
      await turn();
      globalThis.gc();
      await turn();
      if (!ref.deref() && !device._mappedBuffers.size && releases === expected) break;
    }
    assert.equal(ref.deref(), undefined, 'inconclusive: the buffer was not collected');
    assert.equal(device._mappedBuffers.size, 0);
    assert.equal(releases, expected);
    assert.equal(range.byteLength, 4);
    device.destroy();
    device.destroy();
    assert.equal(range.byteLength, 0);
    assert.equal(releases, expected);
  }
}

{
  // destroyResource clears _native and _destroyed even if release() throws.
  const { destroyResource } = await import('../../src/vendor/webgpu/shared/resource-lifecycle.js');
  const resource = { _native: { kind: 'native' }, _destroyed: false };
  assert.throws(() => destroyResource(resource, () => { throw new Error('release boom'); }));
  assert.equal(resource._destroyed, true);
  assert.equal(resource._native, null);
}

console.log('full-surface-lifecycle.test: ok');
