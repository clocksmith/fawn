import assert from 'node:assert/strict';
import test from 'node:test';
import { createBufferDevice } from './buffer-device.js';

function makeDevice(supportsRenderPass = false) {
  const live = new Set(), submissions = [];
  const own = item => { live.add(item); return item; };
  const release = item => assert.equal(live.delete(item), true);
  const driver = {
    supportsRenderPass,
    allocate: size => own(new Uint8Array(size)), release,
    write: (buffer, offset, bytes) => buffer.set(bytes, offset),
    read: (buffer, offset, size) => buffer.slice(offset, offset + size),
    createTexture: () => own({ views: 0 }), createView(texture) { return ++texture.views; },
    releaseTexture: release, createSampler: descriptor => own({ descriptor }), releaseSampler: release,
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

test('invalid color attachments and stale render recordings never reach the driver', async () => {
  const {device, submissions} = makeDevice(true);
  const foreign = makeDevice(true).device;
  const descriptor = { ...desc, usage: 16 | 1 };
  const texture = device.createTexture(descriptor);
  const view = texture.createView();
  const color = { view, loadOp: 'clear', storeOp: 'store' };
  async function invalidPass(desc) {
    const encoder = device.createCommandEncoder();
    encoder.beginRenderPass(desc).end();
    let invalid;
    await rejected(device, () => { invalid = encoder.finish(); });
    await rejected(device, () => device.queue.submit([invalid]));
  }
  try {
    const encoder = device.createCommandEncoder();
    for (const attachment of [{...color, loadOp:'invalid'}, {...color, clearValue:[0,0]}, {...color, clearValue:{r:0,g:0,b:0}}]) {
      assert.throws(() => encoder.beginRenderPass({colorAttachments:[attachment]}), TypeError);
    }
    await invalidPass({colorAttachments:[color, color]});
    await invalidPass({colorAttachments:[{...color, resolveTarget:view}]});
    await invalidPass({colorAttachments:[{...color, view:texture.createView({usage:1})}]});
    await invalidPass({colorAttachments:[{...color, view:foreign.createTexture(descriptor).createView()}]});
    await invalidPass({colorAttachments:[color], depthStencilAttachment:{}});
    const locked = device.createCommandEncoder();
    const active = locked.beginRenderPass({colorAttachments:[color]});
    locked.beginRenderPass({colorAttachments:[color]}).end();
    active.end();
    await rejected(device, () => locked.finish());
    const repeated = device.createCommandEncoder();
    const pass = repeated.beginRenderPass({colorAttachments:[color]});
    pass.end();
    pass.end();
    await rejected(device, () => repeated.finish());
    encoder.beginRenderPass({colorAttachments:[color]}).end();
    const commands = encoder.finish();
    texture.destroy();
    await rejected(device, () => device.queue.submit([commands]));
    assert.equal(submissions.length,0);
  } finally {device.destroy(); foreign.destroy();}
});

test('recorded color is snapshotted and an in-flight attachment survives public destruction', async () => {
  const {device, submissions, live} = makeDevice(true);
  const texture = device.createTexture({...desc,usage:16});
  const encoder = device.createCommandEncoder();
  const clearValue = [1,0.5,0,1];
  const descPass = {colorAttachments:[{view:texture, loadOp:'clear',storeOp:'store',clearValue}]};
  const pass = encoder.beginRenderPass(descPass);
  clearValue.fill(0);
  pass.pushDebugGroup('first');
  pass.popDebugGroup();
  pass.end();
  device.queue.submit([encoder.finish()]);
  texture.destroy();
  await next();
  assert.equal(live.size,1);
  assert.equal(submissions.length,1);
  const [{commands,resolve}] = submissions;
  const [{renderPass}] = commands;
  assert.deepEqual([...renderPass.clearValue],[1,0.5,0,1]);
  assert.equal(renderPass.view,1);
  resolve();
  await device.queue.onSubmittedWorkDone();
  assert.equal(live.size,0);
  device.destroy();
});

test('sampler descriptors reach the driver after WebIDL conversion and device validation', async () => {
  const { device, live } = makeDevice();
  const descriptor = { label: 'shadow', addressModeU: 'repeat', addressModeW: 'mirror-repeat',
    minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 6.5,
    compare: 'greater-equal', lodMaxClamp: 4.03 };
  const sampler = device.createSampler(descriptor);
  descriptor.lodMaxClamp = 0;
  assert.equal(sampler.label, 'shadow');
  assert.deepEqual([...live][0].descriptor, { ...descriptor, addressModeV: 'clamp-to-edge', lodMinClamp: 0,
    lodMaxClamp: Math.fround(4.03), maxAnisotropy: 6 });
  for (const invalid of [{ addressModeU: 'toString' }, { compare: null }, { magFilter: Symbol('x') },
    { lodMaxClamp: 1e100 }, { maxAnisotropy: 4n }]) {
    assert.throws(() => device.createSampler(invalid), TypeError);
  }
  await rejected(device, () => device.createSampler({ maxAnisotropy: -1 }));
  await rejected(device, () => device.createSampler({ lodMinClamp: 5, lodMaxClamp: 4 }));
  assert.equal(live.size, 1);
  device.destroy();
});

test('texture copies reject aliased subresources, validate the whole batch and lease one GPU transfer buffer', async () => {
  const { device, live, submissions } = makeDevice();
  const a = device.createTexture(desc);
  const b = device.createTexture(desc);
  const c = device.createTexture(desc);
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToTexture({ texture: a }, { texture: a, origin: [3, 1] }, [1, 1]);
  await rejected(device, () => encoder.finish());
  const stale = device.createCommandEncoder();
  stale.copyTextureToTexture({ texture: a }, { texture: b }, [2, 1]);
  stale.copyTextureToTexture({ texture: b }, { texture: c }, [1, 2]);
  const staleCommands = stale.finish();
  c.destroy();
  await rejected(device, () => device.queue.submit([staleCommands]));
  assert.equal(submissions.length, 0);
  assert.equal(live.size, 2);

  const ok = device.createCommandEncoder();
  const src = { texture: a, origin: [1, 0] };
  ok.copyTextureToTexture(src, { texture: b }, [4, 1]);
  src.origin[0] = 0;
  ok.copyTextureToTexture({ texture: b }, { texture: a }, [1, 3]);
  device.queue.submit([ok.finish()]);
  a.destroy();
  b.destroy();
  await next();
  assert.equal(live.size, 3);
  assert.equal(submissions.length, 1);
  const copies = submissions[0].commands.map(c => c.textureCopy);
  assert.deepEqual(copies.map(c => c.upload), [false, true, false, true]);
  assert.equal(copies[0].x, 1);
  assert.equal(new Set(copies.map(c => c.buffer)).size, 1);
  submissions[0].resolve();
  await device.queue.onSubmittedWorkDone();
  assert.equal(live.size, 0);
  device.destroy();
});
