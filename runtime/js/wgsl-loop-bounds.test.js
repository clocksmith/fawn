// Which loops the compiler proves to end, and which get a round counter.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWGSLModule, generateHLSL, generateMSL } from './wgsl.js';

function counters(body) {
  const module = createWGSLModule(`
    @group(0) @binding(0) var<storage, read_write> data: array<u32>;
    fn change(p: ptr<function, u32>) { *p = 0; }
    @compute @workgroup_size(1) fn main() { let n = data[0]; var i = 0u; var j = 0i; ${body} data[1] = i + u32(j); }`);
  assert.ok(module.valid, module.messages[0]?.message);
  const stage = { stage: 'compute', entryPoint: 'main' };
  const counts = [generateMSL(module, stage).msl, generateHLSL(module, stage).hlsl]
    .map(text => text.match(/uint rounds_\d+ =/g)?.length ?? 0);
  assert.equal(counts[0], counts[1]);
  return counts[0];
}

test('loops that must end have no round counter', () => {
  for (const body of [
    'for (; i < n; i++) { data[i] = 1; }',
    'for (var k = n; k > 0; k--) { if (k == 3) { continue; } data[k] = 1; }',
    'for (; i < 100; i += 7) {}',
    'for (; j >= 0; j -= 1) {}',
    'for (; 10 > j; j = 2 + j) {}',
    'while (i < n) { data[i] = 1; i++; }',
    'loop { if (i >= n) { break; } data[i] = 1; continuing { i++; } }',
    'loop { data[i] = 1; continuing { i++; break if i == 4; } }',
    'for (; !(i >= n); i++) { if (data[i] == 1) { return; } }',
    'for (; i < n; i++) { for (var k = 0u; k < i; k++) { data[k] = i; } }',
    'for (; i < n; i += 3) {}',
    'for (; i < 100; i -= 7) {}',
    'while (i != n) { i++; }',
    'while (data[0] != 0 && i < 4000) { i++; }',
    'loop { data[i] = 1; if (i >= n || data[i] == 3) { break; } i++; }',
    'loop { if (i == n) { return; } if (data[i] == 1) { continue; } continuing { i++; } }',
    'var k = 9u; while (i < k) { data[i] = 1; k--; }',
  ]) assert.equal(counters(body), 0, body);
});

test('loops that may never end stop after a number of rounds', () => {
  for (const body of [
    'while (data[0] == 0) {}',
    'loop { data[2] = 1; continuing { break if false; } }',
    'for (; i <= data[1]; i++) {}', // data[1] can be the largest value.
    'for (; i < data[1]; i += 2) {}', // The counter can jump from below data[1] over the largest value.
    'for (; i >= 0; i--) {}',
    'for (; i > n; i -= 2) {}',
    'loop { let m = data[i]; if (i >= m - 1) { break; } i += 2; }',
    'loop { if (data[i] == 1) { continue; } if (i >= n) { break; } continuing { i += data[1]; } }',
    'loop { if (i >= n) { if (data[i] == 1) { continue; } break; } continuing { i++; } }',
    'while (i != n) { i += 2; }',
    'while (data[0] != 0 || i < 4000) { i++; }',
    'for (; i < n; i++) { if (data[i] == 1) { i = 0; } }',
    'for (; i < n; i++) { change(&i); }',
    'while (i < n) { if (data[i] == 1) { continue; } i++; }',
    'while (i < n) { if (data[i] == 1) { i++; } }',
    'loop { var k = 0u; if (k > 3) { break; } k++; }',
  ]) assert.equal(counters(body), 1, body);
});

test('the two counters of a loop keep what lives across its rounds', () => {
  const module = createWGSLModule(`
    @group(0) @binding(0) var<storage, read_write> data: array<u32>;
    @compute @workgroup_size(1) fn main() {
      var x = data[0];
      loop { let y = x / 2; if (y == 3) { continue; } x = y ^ data[1]; continuing { data[2] = y; x++; break if x == data[3]; } }
    }`);
  assert.ok(module.valid, module.messages[0]?.message);
  const stage = { stage: 'compute', entryPoint: 'main' };
  for (const text of [generateMSL(module, stage).msl, generateHLSL(module, stage).hlsl]) {
    const outer = text.search(/for \(uint outer_rounds_\d+ = 0u;/);
    assert.ok(outer > 0);
    // A second start of the inner loop must not reset these.
    assert.ok(text.search(/bool first_\d+ = true;/) < outer);
    assert.ok(text.search(/uint y_\d+;/) < outer);
    assert.match(text, /if \((rounds_\d+) != 4294967295u\) \{ break; \}/);
  }
});

test('a limit that a counter could jump over is lowered when it is always the same', () => {
  const text = body => {
    const module = createWGSLModule(`@group(0) @binding(0) var<storage, read_write> data: array<u32>;
      @compute @workgroup_size(1) fn main() { let n = data[0]; ${body} }`);
    return generateMSL(module, { stage: 'compute', entryPoint: 'main' }).msl;
  };
  assert.match(text('for (var i = 0u; i < n; i += 4) { data[i] = 1; }'), /i_\d+ < min\(n_\d+, 4294967292u\)/);
  assert.match(text('for (var i = 0u; i <= n; i++) { data[i] = 1; }'), /i_\d+ <= min\(n_\d+, 4294967294u\)/);
  assert.match(text('for (var i = 0i; i < 4294967; i += 2) { data[i] = 1; }'), /i_\d+ < 4294967[;)]/);
  assert.doesNotMatch(text('for (var i = 0u; i < n; i++) { data[i] = 1; }'), /4294967/);
});
