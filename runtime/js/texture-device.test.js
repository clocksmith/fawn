import assert from 'node:assert/strict';
import test from 'node:test';
import { createBufferDevice } from './buffer-device.js';

function makeDevice() {
  const live = new Set(), submissions = [];
  const own = item => { live.add(item); return item; };
  const release = item => assert.equal(live.delete(item), true);
  const driver = {
    allocate: size => own(new Uint8Array(size)), release,
    write: (buffer, offset, bytes) => buffer.set(bytes, offset),
    read: (buffer, offset, size) => buffer.slice(offset, offset + size),
    createTexture: () => own({ views: 0 }), createView(texture) { texture.views++; },
    releaseTexture: release, createSampler: () => own({}), releaseSampler: release,
    submitCommands(commands) {
      return new Promise(resolve => submissions.push({ commands, resolve }));
    },
    close() { assert.equal(live.size, 0); },
  };
  return { device: createBufferDevice(driver), live, submissions };
}
async function rejected(device, operation) {
  device.pushErrorScope('validation');
  operation();
  assert.equal((await device.popErrorScope())?.name, 'GPUValidationError');
}
const next = () => new Promise(resolve => setImmediate(resolve));
const desc = { size: [5, 3], format: 'rgba8unorm', usage: 7 };

test('texture validation prevents native submissions, including invalidated recordings', async () => {
  const { device, submissions } = makeDevice();
  const other = makeDevice().device;
  const texture = device.createTexture(desc);
  const foreign = other.createTexture(desc);
  const buffer = device.createBuffer({ size: 512, usage: 8 });
  await rejected(device, () => device.createTexture({ ...desc, format: 'r32float' }));
  await rejected(device, () => texture.createView({ baseMipLevel: 1 }));
  await rejected(device, () => device.createSampler({ maxAnisotropy: 2 }));
  assert.throws(() => device.queue.writeTexture({ texture }, {}, {}, [1, 1]), TypeError);
  await rejected(device, () => device.queue.writeTexture({ texture, origin: [4, 2] }, new Uint8Array(8), {}, [2, 1]));
  await rejected(device, () => device.queue.writeTexture({ texture }, new Uint8Array(5), { bytesPerRow: 4 }, [1, 2]));
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: 256 }, [1, 2]);
  encoder.copyTextureToBuffer({ texture: foreign }, { buffer }, [1, 1]);
  let rejectedCommand;
  await rejected(device, () => { rejectedCommand = encoder.finish(); });
  await rejected(device, () => device.queue.submit([rejectedCommand]));
  for (const [pitch, extent] of [[5, [1, 2]], [256, [5, 3]]]) {
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: pitch }, extent);
    await rejected(device, () => enc.finish());
  }
  const stale = device.createCommandEncoder();
  stale.copyTextureToBuffer({ texture }, { buffer }, [1, 1]);
  texture.destroy();
  await rejected(device, () => device.queue.submit([stale.finish()]));
  assert.equal(submissions.length, 0);
  device.destroy(); other.destroy();
});

test('unaligned source data is snapshotted and staging, image and view survive completion', async () => {
  const { device, live, submissions } = makeDevice();
  const texture = device.createTexture(desc);
  const view = texture.createView();
  view.label = 'color';
  device.createSampler();
  const source = Uint8Array.from({ length: 19 }, (_, i) => i + 1);
  device.queue.writeTexture({ texture }, source, { offset: 1, bytesPerRow: 10 }, [2, 2]);
  source.fill(0);
  texture.destroy();
  await next();
  const [{ commands, resolve }] = submissions;
  const [{ textureCopy }] = commands;
  assert.equal(textureCopy.texture.views, 1);
  assert.deepEqual([...textureCopy.buffer.slice(0, 8)], [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual([...textureCopy.buffer.slice(256, 264)], [12, 13, 14, 15, 16, 17, 18, 19]);
  assert.equal(live.size, 3);
  resolve();
  await device.queue.onSubmittedWorkDone();
  assert.equal(live.size, 1);
  device.destroy();
  await next();
  assert.equal(live.size, 0);
});
