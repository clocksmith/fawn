// Timestamps in nanoseconds, also on devices whose tick is something else. Every expected value is exact.
//   node build-host-library.js && node --test gpu-timestamps.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMAND } from './driver-contract.js';
import { createGPUObject } from './gpu-adapter.js';
import { GPUBufferUsage as B } from './gpu-constants.js';
import { fixedPoint } from './gpu-internal.js';
import { readState } from './gpu-object.js';
import { canRecordCommands, recordCommands, resolveHost } from './provider.js';
import { deviceTest, readWords, skipReason, submit } from './tests/frontend-fixture.js';

const FEATURES = { requiredFeatures: ['timestamp-query'] };
const QUERIES = 4;
const BYTES = QUERIES * 8;
// Ticks of real GPUs: 100 MHz, 19.2 MHz, 12.5 MHz, 24 MHz, and one finer than a nanosecond.
const PERIODS = [10, 52.083333, 80, 41.666668, 0.25];

const toTimes = words => Array.from({ length: words.length / 2 }, (_, i) => BigInt(words[i * 2]) + (BigInt(words[i * 2 + 1]) << 32n));

/** This machine's adapter, whose devices claim another tick length. The ticks themselves stay what the GPU writes. */
function gpuWithPeriod(period, seen) {
  const { module, libraryPath, adapterType } = resolveHost();
  return createGPUObject(async () => {
    const { openAdapter } = await import(`./${module}`);
    const adapter = await openAdapter({ abiPath: libraryPath, adapterType });
    const openDevice = async options => {
      seen.driver = await adapter.openDevice(options);
      seen.driver.traits = Object.freeze({ ...seen.driver.traits, timestampPeriod: period });
      return seen.driver;
    };
    return { ...adapter, openDevice };
  }, new Set());
}

const passes = (encoder, querySet) => {
  for (const first of [0, 2]) encoder.beginComputePass({ timestampWrites: { querySet, beginningOfPassWriteIndex: first, endOfPassWriteIndex: first + 1 } }).end();
};

for (const period of PERIODS) {
  test(`ticks of ${period} ns become nanoseconds`, { skip: skipReason() }, async context => {
    const seen = {}, adapter = await gpuWithPeriod(period, seen).requestAdapter();
    if (!adapter.features.has('timestamp-query')) {
      context.skip('this device has no timestamps');
      return;
    }
    const device = await adapter.requestDevice(FEATURES);
    device.onuncapturederror = ({ error }) => assert.fail(error.message);
    try {
      const querySet = device.createQuerySet({ type: 'timestamp', count: QUERIES });
      const [raw, converted] = [0, 1].map(() => device.createBuffer({ size: BYTES + 256, usage: B.QUERY_RESOLVE | B.COPY_SRC | B.COPY_DST }));
      device.queue.writeBuffer(converted, 0, new Uint32Array((BYTES + 256) / 4).fill(9));
      submit(device, encoder => {
        passes(encoder, querySet);
        encoder.resolveQuerySet(querySet, 0, QUERIES, converted, 256);
      });
      // The driver's own command leaves the ticks as they are.
      seen.driver.submit([{ commands: [COMMAND.RESOLVE_QUERY_SET, readState(querySet).native, 0, QUERIES, readState(raw).native, 0] }]);
      const ticks = toTimes(await readWords(device, raw, BYTES)), words = await readWords(device, converted);
      const { multiplier, shift } = fixedPoint(period);
      const times = toTimes(words.slice(64));
      assert.deepEqual(times, ticks.map(tick => (tick * BigInt(multiplier) >> BigInt(shift)) & 0xffffffffffffffffn));
      ticks.forEach((tick, i) => {
        assert.ok(tick > 0n);
        assert.ok(Math.abs(Number(times[i]) / (Number(tick) * period) - 1) < 1e-9, `${tick} ticks became ${times[i]} ns`);
      });
      assert.deepEqual(words.slice(0, 64), Array(64).fill(9), 'bytes before the resolved range stay');
    } finally {
      device.destroy();
    }
  });
}

deviceTest('a recording takes new times on each run', async (device, context) => {
  if (!canRecordCommands(device.queue)) {
    context.skip('this driver cannot record commands');
    return;
  }
  const querySet = device.createQuerySet({ type: 'timestamp', count: QUERIES });
  const times = device.createBuffer({ size: BYTES, usage: B.QUERY_RESOLVE | B.COPY_SRC });
  const encoder = device.createCommandEncoder();
  passes(encoder, querySet);
  encoder.resolveQuerySet(querySet, 0, QUERIES, times, 0);
  const recording = recordCommands(device.queue, [encoder.finish()]);
  let last = 0n;
  for (let run = 0; run < 3; run++) {
    recording.submit();
    const taken = toTimes(await readWords(device, times));
    assert.ok(taken.every((time, i) => time >= (i ? taken[i - 1] : last)) && taken[0] > last, `run ${run}: ${taken} after ${last}`);
    [last] = taken.slice(-1);
  }
}, FEATURES);
