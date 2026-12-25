#!/usr/bin/env node

// Waiting for submitted work: a provider that wakes the program is asked only when it does so, waits end in
// the order they began, and neither a cancelled nor a failed wait holds up the others.

import assert from 'node:assert/strict';
import { SubmittedWork, wakeSubmittedWork } from '../../src/vendor/webgpu/shared/submitted-work.js';

const TURNS = 5;
const never = () => false;

function follow(state) {
  const queue = { _submittedSerial: 1, _completedSerial: 0 };
  const work = new SubmittedWork(queue, () => {
    state.asked += 1;
    if (state.error) throw state.error;
    return state.hasEnded;
  }, true);
  return { queue, work };
}

const state = () => ({ asked: 0, hasEnded: false, error: null });
const turns = async () => { for (let turn = 0; turn < TURNS; turn += 1) await new Promise((resolve) => { setImmediate(resolve); }); };

{
  const order = [];
  const [first, second, cancelled, failing] = [state(), state(), state(), state()];
  const { queue, work } = follow(first);
  let isCancelled = false;
  const waits = [
    work.done(never).then((ended) => order.push(['first', ended])),
    follow(second).work.done(never).then((ended) => order.push(['second', ended])),
    follow(cancelled).work.done(() => isCancelled).then((ended) => order.push(['cancelled', ended])),
    follow(failing).work.done(never).catch((error) => order.push(['failing', error.message])),
  ];
  await turns();
  assert.deepEqual([first, second, cancelled, failing].map(({ asked }) => asked), [1, 1, 1, 1], 'nothing polls while the provider is silent');

  second.hasEnded = true;
  wakeSubmittedWork();
  await turns();
  assert.deepEqual(order, [['second', true]], 'a wake-up ends only what has ended');
  assert.equal(queue._completedSerial, 0);

  first.hasEnded = true;
  isCancelled = true;
  failing.error = new Error('lost');
  wakeSubmittedWork();
  await Promise.all(waits);
  assert.deepEqual(order.slice(1), [['first', true], ['cancelled', false], ['failing', 'lost']]);
  assert.equal(queue._completedSerial, 1);
}

{
  // No wake-up at all: the wait still ends, and nothing keeps the program alive afterwards.
  const quiet = state();
  const wait = follow(quiet).work.done(never);
  quiet.hasEnded = true;
  assert.equal(await wait, true);
  assert.equal(quiet.asked, 2);
  assert(!process.getActiveResourcesInfo().includes('Timeout'), 'no timer is left');
}

{
  const ended = state();
  ended.hasEnded = true;
  const { work } = follow(ended);
  assert.equal(work.thenMap(() => 'mapped', never, assert.fail), 'mapped', 'ended work maps before the call returns');
}

{
  // A map ends when its buffer is free, though later work still runs, and not before the provider says so.
  const running = state();
  const { queue, work } = follow(running);
  const map = { asked: 0, hasEnded: false };
  let mapped = null;
  const wait = work.thenMap(() => 'mapped', never, () => () => { map.asked += 1; return map.hasEnded; }).then((value) => { mapped = value; });
  await turns();
  assert.equal(map.asked, 1, 'nothing asks for the map while the provider is silent');
  map.hasEnded = true;
  wakeSubmittedWork();
  await wait;
  assert.equal(mapped, 'mapped');
  assert.equal(queue._completedSerial, 0, 'the later work still counts as running');
}

{
  const ended = state();
  const { queue, work } = follow(ended);
  let isMapped = false;
  const wait = work.thenMap(() => 'mapped', never, () => () => isMapped);
  ended.hasEnded = true;
  wakeSubmittedWork();
  await turns();
  assert.equal(queue._completedSerial, 1, 'ended work is known at once');
  isMapped = true;
  wakeSubmittedWork();
  assert.equal(await wait, 'mapped');
}

console.log('ok: waits sleep until the provider wakes them');
