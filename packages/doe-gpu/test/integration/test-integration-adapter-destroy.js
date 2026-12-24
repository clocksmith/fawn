// adapter.destroy() is Doe's own addition to WebGPU. An app that calls it runs on either runtime.
import assert from 'node:assert/strict';
import { requestAdapter } from '../../src/native.js';

const MAP_READ = 1;
const COPY_SRC = 4;
const COPY_DST = 8;
const VALUE = 7;

async function copiesOneValue(device) {
  const source = device.createBuffer({ size: 4, usage: COPY_SRC | COPY_DST });
  const target = device.createBuffer({ size: 4, usage: MAP_READ | COPY_DST });
  device.queue.writeBuffer(source, 0, Uint32Array.of(VALUE));
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(source, 0, target, 0, 4);
  device.queue.submit([encoder.finish()]);
  await target.mapAsync(MAP_READ);
  assert.deepEqual([...new Uint32Array(target.getMappedRange())], [VALUE]);
}

const unused = await requestAdapter();
void [unused.features, unused.limits, unused.info];
assert.equal(unused.destroy(), undefined);
assert.equal(unused.destroy(), undefined, 'a second call does nothing');
assert.ok(unused.limits.maxBufferSize > 0, 'what was read before stays readable');
await assert.rejects(unused.requestDevice(), /destroyed/);
console.log('ok: a destroyed adapter gives out no device');

const used = await requestAdapter();
const device = await used.requestDevice();
used.destroy();
used.destroy();
await copiesOneValue(device);
await assert.rejects(used.requestDevice(), { name: 'OperationError' });
device.destroy();
assert.equal((await device.lost).reason, 'destroyed');
used.destroy();
console.log('ok: a device outlives its destroyed adapter');

const early = await requestAdapter();
const opening = early.requestDevice();
early.destroy();
const late = await opening;
await copiesOneValue(late);
late.destroy();
console.log('ok: destroying an adapter does not stop the device it is opening');

assert.ok(!Object.keys(early).includes('destroy'), 'destroy() is not enumerable');
