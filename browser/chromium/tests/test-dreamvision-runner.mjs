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
