// Waiting for jobs on worker threads, with a stand-in for the addon that ends a job when the test says so.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRIVER_ERROR } from './driver-contract.js';
import { NativeJobs } from './native-jobs.js';

function makeJobs() {
  const ended = new Set(), held = [];
  const jobs = new NativeJobs({ job_ended: (job) => (ended.has(job) ? 1 : 0) }, { hold: { add: (change) => { held.push(change); } } });
  return { jobs, held, end: (job) => { ended.add(job); jobs.settle(); } };
}

test('everybody who waits for the same result shares one job, and only waiting keeps the process alive', async () => {
  const { jobs, held, end } = makeJobs();
  let starts = 0;
  const begin = () => { starts++; return 1; };
  const waits = [jobs.wait('a', begin), jobs.wait('a', begin)];
  assert.deepEqual([starts, held], [1, [1]]);
  end(1);
  await Promise.all(waits);
  assert.deepEqual(held, [1, -1]);
  await jobs.wait('a', begin); // ended, but nobody took its result yet
  assert.deepEqual([starts, jobs.take('a'), jobs.take('a')], [1, 1, 0]);
});

test('taking a result early answers those who wait for it', async () => {
  const { jobs, held } = makeJobs(), wait = jobs.wait('a', () => 1);
  assert.equal(jobs.take('a'), 1);
  await wait;
  assert.deepEqual(held, [1, -1]);
});

test('without a thread the caller goes on at once, and closing refuses every wait', async () => {
  const { jobs, held } = makeJobs();
  await jobs.wait('a', () => 0);
  assert.deepEqual([jobs.take('a'), held], [0, []]);
  const wait = jobs.wait('b', () => 2);
  jobs.close();
  await assert.rejects(wait, { code: DRIVER_ERROR.DEVICE_LOST });
  assert.deepEqual([jobs.take('b'), held], [0, [1, -1]]);
});
