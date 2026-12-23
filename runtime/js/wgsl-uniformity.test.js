// Which shaders the uniformity analysis accepts, for the cases where control flow, variables and calls meet.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWGSLModule } from './wgsl.js';

const HEAD = `
var<private> own: u32;
var<workgroup> shared_count: u32;
var<workgroup> shared_list: array<u32, 4>;
@group(0) @binding(0) var<uniform> same: u32;
@group(0) @binding(1) var<storage, read_write> data: array<u32>;`;
const check = (body, functions = '') => createWGSLModule(`${HEAD}\n${functions}
  @compute @workgroup_size(4) fn main(@builtin(local_invocation_index) id: u32, @builtin(workgroup_id) group: vec3u) { ${body} }`);

function expect(accepted, cases) {
  for (const [body, functions] of cases) {
    const { valid, messages } = check(body, functions);
    assert.equal(valid, accepted, `${functions ?? ''} ${body}: ${messages[0]?.message}`);
    if (!accepted) assert.match(messages[0].message, /needs (uniform control flow|the same value)/);
  }
}

test('control flow meets again only after statements that always go on', () => {
  expect(true, [
    ['if (same == 1) { workgroupBarrier(); }'],
    ['if (group.x == 1) { workgroupBarrier(); }'],
    ['if (id == 1) { data[0] = 1; } workgroupBarrier();'],
    ['for (var i = 0u; i < id; i++) { data[i] = 1; } workgroupBarrier();'],
    ['for (var i = 0u; i < same; i++) { workgroupBarrier(); }'],
    ['switch id { case 1: { break; } default: { data[0] = 1; } } workgroupBarrier();'],
    ['return; workgroupBarrier();'],
  ]);
  expect(false, [
    ['if (id == 1) { workgroupBarrier(); }'],
    ['if (id == 1) { return; } workgroupBarrier();'],
    ['if (same == 0 && own == 0) { storageBarrier(); }'],
    ['for (var i = 0u; i < id; i++) { workgroupBarrier(); }'],
    ['loop { if (id == 1) { break; } workgroupBarrier(); }'],
    ['loop { workgroupBarrier(); if (id == 1) { break; } }'],
    ['loop { if (id == 1) { continue; } continuing { workgroupBarrier(); break if same == 1; } }'],
    ['loop { if (same == 1) { break; } if (id == 1) { return; } } workgroupBarrier();'],
    ['if (same == 1) {} else if (id == 1) {} else { workgroupBarrier(); }'],
  ]);
});

test('variables keep what every path left in them', () => {
  expect(true, [
    ['var x = id; x = same; if (x == 1) { workgroupBarrier(); }'],
    ['var x = 0u; for (var i = 0u; i < 4; i++) { x += same; } if (x == 1) { workgroupBarrier(); }'],
    ['var v = vec2u(id); v.yx = vec2u(same); if (v.x == 1) { workgroupBarrier(); }'],
    ['var x = same; if (same == 1) { x = id; return; } if (x == 1) { workgroupBarrier(); }'],
  ]);
  expect(false, [
    ['var x = 0u; if (id == 1) { x = 1; } if (x == 1) { workgroupBarrier(); }'],
    ['var x = 0u; loop { if (x == 1) { workgroupBarrier(); } x = id; if (same == 1) { break; } }'],
    ['var x = 0u; loop { if (same == 1) { break; } x = id; } if (x == 1) { workgroupBarrier(); }'],
    [
      'var x = 0u; switch same { case 1: { x = id; break; } default: {} } if (x == 1) { workgroupBarrier(); }',
    ],
    ['var a = array<u32, 4>(); a[id] = 1; if (a[0] == 1) { workgroupBarrier(); }'],
    ['var v = vec2u(id); v.y = same; if (v.y == 1) { workgroupBarrier(); }'],
    [
      'var x = 0u; loop { let y = x; if (same == 1) { continue; } x = id; continuing { if (x == 1) { workgroupBarrier(); } break if y == 1; } }',
    ],
  ]);
});

test('functions pass requirements and varying values to their callers', () => {
  expect(true, [
    ['if (id == 1) { put(&data[0]); }', 'fn put(p: ptr<storage, u32, read_write>) { *p = 1; }'],
    [
      'var x = same; read(&x); if (id == 1) { _ = read(&x); } if (x == 1) { workgroupBarrier(); }',
      'fn read(p: ptr<function, u32>) -> u32 { return *p; }',
    ],
    [
      'var x = id; clear(&x); if (x == 1) { workgroupBarrier(); }',
      'fn clear(p: ptr<function, u32>) { *p = 0; }',
    ],
    ['if (first(same, id) == 1) { workgroupBarrier(); }', 'fn first(a: u32, b: u32) -> u32 { return a; }'],
    ['if (workgroupUniformLoad(&shared_count) == 1) { workgroupBarrier(); }'],
  ]);
  expect(false, [
    ['if (id == 1) { sync(); }', 'fn sync() { inner(); } fn inner() { workgroupBarrier(); }'],
    ['maybe(id);', 'fn maybe(x: u32) { if (x == 1) { workgroupBarrier(); } }'],
    ['var x = id; maybe(&x);', 'fn maybe(p: ptr<function, u32>) { if (*p == 1) { workgroupBarrier(); } }'],
    [
      'var x = 0u; fill(&x, id); if (x == 1) { workgroupBarrier(); }',
      'fn fill(p: ptr<function, u32>, v: u32) { *p = v; }',
    ],
    [
      'var x = 0u; if (id == 1) { one(&x); } if (x == 1) { workgroupBarrier(); }',
      'fn one(p: ptr<function, u32>) { *p = 1; }',
    ],
    [
      'var x = 0u; var y = id; copy(&x, &y); if (x == 1) { workgroupBarrier(); }',
      'fn copy(a: ptr<function, u32>, b: ptr<function, u32>) { *a = *b; }',
    ],
    ['if (second(same, id) == 1) { workgroupBarrier(); }', 'fn second(a: u32, b: u32) -> u32 { return b; }'],
    ['_ = workgroupUniformLoad(&shared_list[id]);'],
    ['load(&shared_list[id]);', 'fn load(p: ptr<workgroup, u32>) { _ = workgroupUniformLoad(p); }'],
  ]);
});

test('diagnostic filters choose the severity, and the message names the call', () => {
  const fragment = (filter, attribute = '') => createWGSLModule(`${filter} @fragment ${attribute} fn main(@location(0) x: f32) {
    if (x > 0) { _ = dpdx(x); } }`);
  const [error] = fragment('').messages;
  assert.equal(fragment('').valid, false);
  assert.match(error.message, /'dpdx' needs uniform control flow/);
  assert.equal(error.line, 2);
  for (const type of ['warning', 'info']) {
    const { valid, messages } = fragment(`diagnostic(${type}, derivative_uniformity);`);
    assert.ok(valid);
    assert.deepEqual(messages.map(message => message.type), [type]);
  }
  assert.deepEqual(fragment('diagnostic(off, derivative_uniformity);').messages, []);
  assert.deepEqual(fragment('', '@diagnostic(off, derivative_uniformity)').messages, []);
  assert.equal(
    fragment('diagnostic(off, derivative_uniformity);', '@diagnostic(error, derivative_uniformity)').valid,
    false
  );
});

test('subgroup operations only need their own subgroup to agree', () => {
  const messages = body => createWGSLModule(`enable subgroups; @compute @workgroup_size(8)
    fn main(@builtin(subgroup_id) id: u32, @builtin(subgroup_invocation_id) lane: u32) { ${body} }`,
    { features: ['subgroups'] }).messages.map(({ message }) => message);
  assert.deepEqual(messages('if (id == 1) { _ = subgroupAdd(lane); }'), []);
  assert.deepEqual(messages('if (subgroupAny(id == 3)) { _ = subgroupAdd(lane); }'), []);
  // WGSL counts the argument too, although every invocation gets the same result.
  assert.match(messages('if (subgroupAny(lane == 3)) { _ = subgroupAdd(lane); }')[0], /'subgroupAdd' needs uniform/);
  assert.deepEqual(messages('_ = subgroupShuffleUp(lane, id); workgroupBarrier();'), []);
  assert.match(messages('if (id == 1) { workgroupBarrier(); }')[0], /'workgroupBarrier' needs uniform/);
  assert.match(messages('if (subgroupAny(id == 3)) { workgroupBarrier(); }')[0], /'workgroupBarrier' needs uniform/);
  assert.match(messages('if (lane == 1) { _ = subgroupAdd(lane); }')[0], /'subgroupAdd' needs uniform/);
  assert.match(messages('_ = subgroupShuffleUp(id, lane);')[0], /'subgroupShuffleUp' needs the same value/);
});
