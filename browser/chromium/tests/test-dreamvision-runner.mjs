// Deterministic coverage of cancellation while a preview readback is outstanding.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const sandbox = createContext({ AbortController, Promise });
runInContext(readFileSync(new URL('../resources/dreamvision/preview-runner.js', import.meta.url), 'utf8'),
  sandbox);
const createRunner = runInContext('createDreamvisionRunner', sandbox);
const originalFrame = { data: new Uint8Array([3]) };
const events = [];
let announce;
let finishRead;
const started = new Promise(resolve => { announce = resolve; });
const readback = new Promise(resolve => { finishRead = resolve; });
const runner = createRunner({
  device: {},
  trial: {
    surface() {
      const id = events.length;
      events.push(['created', id]);
      return {
        read: () => originalFrame,
        destroy: () => events.push(['destroyed', id]),
      };
    },
    seed() {},
  },
  score: {
    measure: () => ({ total: 1 }),
    async run(candidate, gravity, initial, signal) {
      events.push(['started', gravity]);
      announce();
      await readback;
      signal.throwIfAborted();
      throw new Error('A cancelled run unexpectedly continued.');
    },
  },
  state: {
    save: () => { events.push(['saved']); return Object.freeze({}); },
    restore: () => events.push(['restored']),
    release: () => events.push(['released']),
  },
});
assert.equal(await runner.reset(), originalFrame);
const comparison = runner.compare();
const rejection = assert.rejects(comparison, { name: 'AbortError' });
await started;
const closed = runner.close();
assert.equal(runner.close(), closed);
assert.equal(events.some(([kind]) => kind === 'released' || kind === 'destroyed'), false);
finishRead();
await rejection;
await closed;
assert.deepEqual(events, [
  ['created', 0],
  ['created', 1],
  ['saved'],
  ['restored'],
  ['started', -25],
  ['released'],
  ['destroyed', 0],
  ['destroyed', 1],
]);
console.log('PASS: cancel drains pending read before releasing the checkpoint and surfaces');

for (const file of ['preview-state-webgpu.js', 'preview-state-doe.js']) {
  runInContext(readFileSync(new URL('../resources/dreamvision/' + file, import.meta.url), 'utf8'),
    sandbox);
}
const createDoeState = runInContext('createDreamvisionDoeState', sandbox);

function fieldSurface(readFace, gravity) {
  const texture = (name, format) => ({ name, format, width: 128, height: 128 });
  const pair = (name, format) => ({
    readFace,
    textures: [texture(name + '0', format), texture(name + '1', format)],
  });
  return {
    fields: {
      velocity: pair('velocity', 'rgba32float'),
      pressure: pair('pressure', 'r32float'),
      dye: pair('dye', 'rgba32float'),
      divergence: texture('divergence', 'r32float'),
      curl: texture('curl', 'r32float'),
    },
    gravity,
    setGravity(value) { this.gravity = value; },
  };
}

const device = {};
const nativeHandle = Object.freeze({});
const calls = [];
let failRestore = false;
const bridge = {
  capture(owner, sources) {
    assert.equal(owner, device);
    calls.push(['capture', Array.from(sources, source => source.name)]);
    return nativeHandle;
  },
  async restore(owner, handle, targets) {
    assert.equal(owner, device);
    assert.equal(handle, nativeHandle);
    calls.push(['restore', Array.from(targets, target => target.name)]);
    if (failRestore) throw new Error('restore refused');
  },
  release(owner, handle) {
    assert.equal(owner, device);
    assert.equal(handle, nativeHandle);
    calls.push(['release']);
  },
};
const state = createDoeState(device, bridge);
const original = fieldSurface(1, -25);
const candidate = fieldSurface(0, 25);
const checkpoint = await state.save(original);
assert.deepEqual(Object.keys(checkpoint), []);
await assert.rejects(state.restore(checkpoint, original), /distinct preview textures/);
await assert.rejects(createDoeState({}, bridge).restore(checkpoint, candidate), /unavailable/);
const wrongSize = fieldSurface(0, 25);
wrongSize.fields.curl.width = 64;
await assert.rejects(state.restore(checkpoint, wrongSize), /matching shapes/);
failRestore = true;
await assert.rejects(state.restore(checkpoint, candidate), /restore refused/);
assert.equal(candidate.gravity, 25);
failRestore = false;
await state.restore(checkpoint, candidate);
assert.equal(candidate.gravity, -25);
await state.release(checkpoint);
await state.release(checkpoint);
await assert.rejects(state.restore(checkpoint, candidate), /unavailable/);
assert.deepEqual(calls, [
  ['capture', ['velocity1', 'velocity0', 'pressure1', 'pressure0', 'dye1', 'dye0', 'divergence', 'curl']],
  ['restore', ['velocity0', 'velocity1', 'pressure0', 'pressure1', 'dye0', 'dye1', 'divergence', 'curl']],
  ['restore', ['velocity0', 'velocity1', 'pressure0', 'pressure1', 'dye0', 'dye1', 'divergence', 'curl']],
  ['release'],
]);
console.log('PASS: Doe adapter keeps handle scope, logical face order, and native failure semantics');

const bindCheckpointVersion = runInContext('createFawnDreamvisionCheckpointBridge', sandbox);
assert.equal(bindCheckpointVersion({ queue: { fawnTextureCheckpointVersion: 0 } }), null);
const nativeEvents = [];
let refusedCapture = false;
let scopes = [];
const testDevice = {
  pushErrorScope(filter) { scopes.push({ filter, error: null }); },
  async popErrorScope() { return scopes.pop().error; },
  queue: {
    fawnTextureCheckpointVersion: 1,
    async onSubmittedWorkDone() { nativeEvents.push('drained'); },
    async fawnTextureCheckpoint(operation, token, textures) {
      nativeEvents.push([operation, token, Array.from(textures)]);
      if (operation === 1 && refusedCapture) scopes.at(-1).error = { message: 'native refusal' };
    },
  },
};
const nativeBinding = bindCheckpointVersion(testDevice);
const saved = await nativeBinding.capture(testDevice, ['parent']);
assert.deepEqual(Object.keys(saved), []);
await assert.rejects(nativeBinding.restore({}, saved, ['foreign']), /different device/);
await nativeBinding.restore(testDevice, saved, ['child']);
await nativeBinding.release(testDevice, saved);
await nativeBinding.release(testDevice, saved);
refusedCapture = true;
await assert.rejects(nativeBinding.capture(testDevice, ['parent']), /native refusal/);
refusedCapture = false;
const secondBinding = bindCheckpointVersion(testDevice);
const secondCheckpoint = await secondBinding.capture(testDevice, ['other']);
await secondBinding.release(testDevice, secondCheckpoint);
assert.deepEqual(nativeEvents, [
  'drained', [1, 1, ['parent']], [2, 1, ['child']], [3, 1, []],
  'drained', [1, 2, ['parent']], [3, 2, []],
  'drained', [1, 3, ['other']], [3, 3, []],
]);
assert.equal(scopes.length, 0);
console.log('PASS: device queue checkpoint binding drains, scopes errors, and closes opaque tokens');
