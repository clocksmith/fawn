// The argument table of a Metal stage after pipelines with different layouts, against a model. Needs no Metal.
//   node --test metal-tables.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STAGE, createBindGroup, createBindGroupLayout, createPipelineLayout } from './metal-bindings.js';
import { NO_STAGE, OP } from './metal-stream.js';
import { StageTables } from './metal-tables.js';
import { BoundState } from './native-bound-state.js';

const COMPUTE_BIT = 4, ENTRY_WORDS = 3, DATA_SLOT = 30, IMMEDIATES_WORD = 32;

/** What Metal has bound after the calls that StageTables makes. */
class Table {
  slots = [];
  data = [];
  sent = 0;
  words = [];
  length = 0;
  range(op, stage, first, count, words) {
    assert.deepEqual([op, stage], [OP.COMPUTE_BUFFERS, NO_STAGE]);
    for (let i = 0; i < count; i++) this.slots[first + i] = words[i * ENTRY_WORDS];
    this.length = words.length;
  }
  bytes(op, stage, slot, words, count) {
    assert.deepEqual([op, stage, slot], [OP.COMPUTE_BYTES, NO_STAGE, DATA_SLOT]);
    this.data = Array.from(words.subarray(0, count));
    this.sent++;
  }
}

let handles = 0;
const layoutOf = buffers => createBindGroupLayout({ entries: Array.from({ length: buffers }, (_, binding) => ({
  binding, visibility: COMPUTE_BIT, kind: 'buffer', type: 'storage' })) });
const groupOf = layout => createBindGroup({ layout, entries: layout.items.map(() => {
  handles++;
  return { buffer: { handle: handles }, offset: 0, size: handles * 4 };
}) });
const pipelineLayout = (bindGroupLayouts, immediateSize = 0) => createPipelineLayout({ bindGroupLayouts, immediateSize });

function setup() {
  const table = new Table(), tables = new StageTables(table, STAGE.compute), state = new BoundState();
  const check = (layout, groups, immediates = []) => {
    tables.apply(layout, state, true);
    const ranges = groups.map(({ stages }) => stages[STAGE.compute]);
    const wanted = ranges.flatMap(({ buffers }) => buffers.filter((_, i) => i % ENTRY_WORDS === 0));
    const sizes = ranges.flatMap(range => range.sizes);
    assert.deepEqual(table.slots.slice(0, wanted.length), wanted);
    assert.deepEqual(table.data.slice(0, sizes.length), sizes);
    assert.deepEqual(table.data.slice(IMMEDIATES_WORD, IMMEDIATES_WORD + immediates.length), immediates);
  };
  return { table, state, check, set: (index, group) => state.setGroup(index, group, [], 0, 0) };
}

const one = layoutOf(1), two = layoutOf(2);

test('a group that stays set is bound again after another pipeline used its slots', () => {
  const { check, set } = setup();
  const both = pipelineLayout([one, one]), large = pipelineLayout([two]);
  const first = groupOf(one), second = groupOf(one), wide = groupOf(two);
  set(0, first);
  set(1, second);
  check(both, [first, second]);
  set(0, wide);
  check(large, [wide]);
  set(0, first);
  check(both, [first, second]);
});

test('buffer sizes are complete after a pipeline that needed fewer', () => {
  const { check, set } = setup();
  const both = pipelineLayout([one, one]), small = pipelineLayout([one]);
  const second = groupOf(one), other = groupOf(one);
  set(0, groupOf(one));
  set(1, second);
  check(both, []);
  set(0, other);
  check(small, [other]);
  check(both, [other, second]);
});

test('immediates and sizes share a slot, and repeated state is not sent again', () => {
  const { table, state, check, set } = setup();
  const short = pipelineLayout([one], 4), long = pipelineLayout([one], 8), none = pipelineLayout([one]);
  const group = groupOf(one);
  set(0, group);
  state.setImmediates(0, Uint32Array.of(7, 8));
  check(short, [group], [7]);
  check(long, [group], [7, 8]);
  const { sent } = table;
  check(long, [group], [7, 8]);
  check(none, [group]);
  assert.equal(table.sent, sent);
  state.setImmediates(4, Uint32Array.of(9));
  check(long, [group], [7, 9]);
});
