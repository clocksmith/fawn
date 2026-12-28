// Bindings that overlap within a stage. These checks use only frontend state.
import assert from 'node:assert/strict';
import test from 'node:test';
import { USAGE, aliasesWritable } from './gpu-usage.js';

function binding(buffer, values) {
  return { buffer, usage: USAGE.STORAGE, visibility: 4, offset: 0, size: 16, dynamicIndex: -1, ...values };
}

test('two slots can bind the same group at different dynamic offsets', () => {
  const group = { buffers: [binding({}, { dynamicIndex: 0 })], views: [] };
  const groups = [group, null, group];
  assert.equal(aliasesWritable(groups, [[16], [], [32]]), false);
  assert.equal(aliasesWritable(groups, [[16], [], [24]]), true);
  assert.equal(aliasesWritable(groups, null), true);
  assert.equal(aliasesWritable([group], null), false);
});

test('buffer aliases require overlapping bytes and stages and at least one write', () => {
  const buffer = {};
  const read = binding(buffer, { usage: USAGE.READ });
  const alias = other => aliasesWritable([{ buffers: [read, other], views: [] }], null);
  assert.equal(alias(binding(buffer, { offset: 16 })), false);
  assert.equal(alias(binding(buffer, { offset: 12 })), true);
  assert.equal(alias(binding(buffer, { visibility: 2 })), false);
  assert.equal(alias(binding(buffer, { usage: USAGE.READ })), false);
  assert.equal(alias(binding({})), false);
  const dynamic = binding(buffer, { dynamicIndex: 0 });
  const group = { buffers: [read, dynamic], views: [] };
  assert.equal(aliasesWritable([group], [[16]]), false);
  assert.equal(aliasesWritable([group], [[0]]), true);
});

test('writable texture aliases check subresources both within and between groups', () => {
  const view = { texture: {}, aspects: 1, baseMipLevel: 0, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 2 };
  const write = { view, visibility: 2, usage: USAGE.WRITE_ONLY_STORAGE };
  const read = { view: { ...view, baseArrayLayer: 1 }, visibility: 2, usage: USAGE.READ };
  const group = (...views) => ({ buffers: [], views });
  assert.equal(aliasesWritable([group(write, read)], null), true);
  assert.equal(aliasesWritable([group(write), group(read)], null), true);
  assert.equal(aliasesWritable([group(read), group(read)], null), false);
  assert.equal(aliasesWritable([group(write), group({ ...read, visibility: 4 })], null), false);
  for (const field of [{ baseArrayLayer: 2 }, { baseMipLevel: 1 }, { aspects: 2 }, { texture: {} }]) {
    const other = { ...read, view: { ...view, ...field } };
    assert.equal(aliasesWritable([group(write), group(other)], null), false);
  }
});
