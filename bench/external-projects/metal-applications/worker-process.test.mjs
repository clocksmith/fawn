import assert from 'node:assert/strict';
import test from 'node:test';
import { runWorker } from './worker-process.mjs';

const result = { application: 'control', provider: 'doe', samples: [1, 2] };
const print = `console.log('${JSON.stringify(result)}');`;
const run = (script, timeout) => runWorker('control', 'doe', ['-e', script], timeout);

test('a completed child returns its result', () => {
  assert.deepEqual(run(print), result);
});

test('a reported worker error survives in the failed process record', () => {
  const record = run(`${print} console.error('Error: unavailable memory counter'); process.exitCode = 1;`);
  assert.deepEqual(record, {
    application: 'control', provider: 'doe', error: 'status 1, signal null: Error: unavailable memory counter',
  });
});

test('a child that prints a result and keeps a handle open fails the comparison', () => {
  const record = run(`${print} setInterval(() => {}, 1000);`, 500);
  assert.equal(record.application, 'control');
  assert.equal(record.provider, 'doe');
  assert.match(record.error, /worker timed out after 500 ms/);
  assert.ok(!('samples' in record));
});
