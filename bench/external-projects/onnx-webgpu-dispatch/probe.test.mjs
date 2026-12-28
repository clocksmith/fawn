import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { observe, sha256 } from './observe.mjs';
import { scalarTiles } from './scalar-tiles.mjs';
import { allocate, summarize } from './timestamps.mjs';
import { readRun, report } from './report.mjs';

test('subtract the epoch before converting to numbers and retain overlapping and rounded samples', () => {
  const epoch = 1n << 60n;
  const events = [
    { kind: 'dispatch', first: 0, last: 1, label: 'A' }, { kind: 'clear', first: 2, last: 3 },
    { kind: 'dispatch', first: 4, last: 5, label: 'A' }, { kind: 'copy', first: 6, last: 7 },
  ];
  const result = summarize(events, [0n, 15n, 14n, 25n, 35n, 37n, 38n, 38n].map(n => n + epoch));
  assert.deepEqual(result.totalsNs, { dispatch: 17, clear: 11, copy: 0 });
  assert.deepEqual(result.byShader, [{ label: 'A', calls: 2, ns: 17 }]);
  assert.equal(result.gapsNs, 11);
  assert.equal(result.overlapNs, 1);
  assert.equal(result.residualNs, 10);
  assert.equal(result.spanNs, 38);
  assert.equal(result.zeroDurations, 1);
});

test('incomplete, uninitialized and backwards timestamps are failures', () => {
  const event = [{ kind: 'dispatch', first: 0, last: 1 }];
  assert.throws(() => summarize(event, [0n, 2n]), /missing/);
  assert.throws(() => summarize(event, [2n, 1n]), /invalid/);
  assert.throws(() => summarize(event, [2n, 2n]), /usable/);
  const set = allocate({ createQuerySet: desc => desc });
  for (let i = 0; i < set.querySet.count; i += 2) assert.equal(set.pair().beginningOfPassWriteIndex, i);
  assert.throws(() => set.pair(), /capacity/);
});

test('scalar workgroup experiment rejects unfamiliar MatMul code and leaves unrelated shaders alone', () => {
  const code = 'fn unexpected() {}';
  assert.throws(() => scalarTiles({ code, label: 'MatMul' }, sha256(code)), /unrecognized/);
  assert.equal(scalarTiles({ code, label: 'Add' }, sha256(code)), code);
});

function fakeGpu(t) {
  const calls = [], groups = [], querySets = [];
  let memory;
  const device = {
    queue: { submit() { calls.push('submit'); }, writeBuffer() {} },
    createShaderModule: () => ({}), createComputePipeline: () => ({}), createComputePipelineAsync: async () => ({}),
    createQuerySet({ count }) {
      const set = { values: new BigUint64Array(count), destroy() {} };
      querySets.push(set);
      return set;
    },
    createBuffer({ size }) {
      memory = new ArrayBuffer(size);
      return { mapAsync: async () => {}, getMappedRange: () => memory, unmap() {}, destroy() {} };
    },
    createCommandEncoder() {
      return {
        beginComputePass({ timestampWrites } = {}) {
          if (timestampWrites) {
            const { querySet, beginningOfPassWriteIndex: a, endOfPassWriteIndex: b } = timestampWrites;
            querySet.values[a] = BigInt(10 + a);
            querySet.values[b] = BigInt(10 + b);
          }
          return {
            setPipeline() {}, setBindGroup(...args) { groups.push(args); }, dispatchWorkgroups() { calls.push('dispatch'); },
            end() {},
          };
        },
        clearBuffer() { calls.push('clear'); }, copyBufferToBuffer() { calls.push('copy'); }, finish: () => ({}),
        resolveQuerySet(set, first, count, target, offset) {
          calls.push('resolve');
          new BigUint64Array(memory, offset, count).set(set.values.subarray(first, first + count));
        },
      };
    },
  };
  const adapter = { info: { vendor: 'test' }, features: new Set(['subgroups', 'subgroup-size-control', 'timestamp-query']),
    async requestDevice({ requiredFeatures }) { device.features = new Set(requiredFeatures); return device; } };
  const setGlobal = (name, value) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  };
  setGlobal('navigator', { gpu: { requestAdapter: async () => adapter } });
  setGlobal('GPUBufferUsage', { QUERY_RESOLVE: 1, COPY_SRC: 2, MAP_READ: 4, COPY_DST: 8 });
  setGlobal('GPUMapMode', { READ: 1 });
  return { calls, groups, querySets };
}

test('split passes replay state, keep submission order and defer every resolve to a final batch', async t => {
  const { calls, groups, querySets } = fakeGpu(t);
  const recorder = observe({ mode: 'gpu', variant: 'no-subgroups', samples: 2 });
  const adapter = await navigator.gpu.requestAdapter();
  assert.deepEqual([...adapter.features], ['timestamp-query']);
  const device = await adapter.requestDevice();
  const module = device.createShaderModule({ code: 'source', label: 'Tile' });
  const pipeline = await device.createComputePipelineAsync({ compute: { module } });
  const group = {};
  for (let i = 0; i < 2; i++) {
    recorder.begin();
    device.queue.writeBuffer({}, 0, new Float32Array(5), 1, 2);
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer({ size: 512 }, 32);
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    const offsets = Uint32Array.of(1, 256, 2);
    pass.setBindGroup(0, group, offsets, 1, 1);
    offsets.fill(0);
    pass.dispatchWorkgroups(3);
    pass.dispatchWorkgroups(4, 5);
    pass.end();
    encoder.copyBufferToBuffer({}, 0, {}, 0, 32);
    device.queue.submit([encoder.finish()]);
    recorder.end();
  }
  assert.equal(querySets.length, 2);
  assert.ok(!calls.includes('resolve'));
  const result = await recorder.finish();
  assert.deepEqual(calls.slice(-4), ['resolve', 'resolve', 'copy', 'submit']);
  assert.deepEqual(groups, Array(4).fill([0, group, [256]]));
  assert.ok(result.adapters[0].offered.includes('subgroups'));
  assert.deepEqual(result.adapters[0].requested, []);
  assert.deepEqual(result.adapters[0].enabled, ['timestamp-query']);
  for (const step of result.steps) {
    assert.deepEqual(step.events.map(e => e.kind), ['clear', 'dispatch', 'dispatch', 'copy']);
    assert.equal(step.events[0].bytes, 480);
    assert.deepEqual(step.events[2].grid, [4, 5, 1]);
    assert.equal(step.events[2].source, sha256('source'));
    assert.equal(step.writes.bytes, 8);
    assert.equal(step.ticksNs.length, 12);
    assert.deepEqual(step.gpu.totalsNs, { dispatch: 2, clear: 3, copy: 3 });
  }
});

test('a paired report rejects changed inputs, exposes changed WGSL and does not hide output differences', () => {
  const plain = { provider: 'dawn', variant: 'base', mode: 'plain', machine: { host: 'A' }, inputs: { model: '1' },
    adapters: [{ enabled: ['timestamp-query'], info: { vendor: 'gpu' } }], library: { sha256: 'lib' },
    warmMs: [], wallMs: [4], meanMs: 4, output: 'out', steps: [] };
  const step = { events: [{ kind: 'dispatch', label: 'MatMul', compiled: 'a', source: 'a' }],
    ticksNs: ['10', '11'], writes: { hostMs: 0, calls: 0, bytes: 0 }, gpu: { byShader: [], totalsNs: { dispatch: 1, copy: 0, clear: 0 },
      gapsNs: 0, overlapNs: 0, zeroDurations: 0, residualNs: 0, spanNs: 1 } };
  const gpu = { ...plain, mode: 'gpu', meanMs: 5, wallMs: [5], steps: [step] };
  assert.throws(() => report([plain]), /need both/);
  assert.throws(() => report([plain, { ...gpu, inputs: { model: '2' } }]), /different inputs/);
  assert.throws(() => report([plain, { ...gpu, dawnOptions: ['changed'] }]), /provider or adapter/);
  const other = structuredClone(gpu);
  other.steps[0].events[0].compiled = 'b';
  const rows = report([plain, gpu, { ...plain, provider: 'doe' }, { ...other, provider: 'doe', output: 'different' }]);
  assert.equal(rows.sameSequence.base, false);
  assert.equal(rows.rows[1].probePreservedOutput, false);
  assert.equal(rows.rows[0].overheadMs, 1);
});

test('the offline report independently reads the output and replays raw timestamp pairs', t => {
  const directory = mkdtempSync(join(tmpdir(), 'minilm-probe-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bytes = Buffer.alloc(8 * 128 * 384 * 4, 1);
  const events = [{ kind: 'dispatch', label: 'Add', grid: [1, 2, 3], first: 0, last: 1, source: 'a', compiled: 'a' }];
  const step = { events, ticksNs: ['10', '40'], gpu: summarize(events, [10n, 40n]) };
  const run = { qualified: false, application: 'sentence-embedding', provider: 'doe', mode: 'gpu', variant: 'base',
    wallMs: [1], meanMs: 1, steps: [step], output: sha256(bytes) };
  const save = () => writeFileSync(join(directory, 'run.json'), JSON.stringify(run));
  writeFileSync(join(directory, 'output.bin'), bytes);
  save();
  assert.deepEqual(readRun(directory), run);
  step.ticksNs[1] = '41';
  save();
  assert.throws(() => readRun(directory), /raw timestamps/);
  step.ticksNs[1] = '40';
  step.gpu.spanNs = 42;
  save();
  assert.throws(() => readRun(directory), /GPU totals/);
  bytes[0]++;
  writeFileSync(join(directory, 'output.bin'), bytes);
  assert.throws(() => readRun(directory), /output digest/);
});
