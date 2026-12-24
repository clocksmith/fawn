// Which loops the compiler proves to end, which get a round counter, and what follows a counted loop.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { testUnless } from './tests/test-unless.js';
import { createWGSLModule, generateHLSL, generateMSL } from './wgsl.js';

const DXC = process.env.DOE_JS_DXC ?? 'dxc';
const noDXC = spawnSync(DXC, ['--version']).error ? 'needs DXC: set DOE_JS_DXC' : '';
const COMPUTE = Object.freeze({ stage: 'compute', entryPoint: 'main' });

function counters(body) {
  const module = createWGSLModule(`
    @group(0) @binding(0) var<storage, read_write> data: array<u32>;
    @group(0) @binding(1) var image: texture_2d<f32>;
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
    'while (i != array(1u, 0u)[i & 1]) { i++; }', // The limit changes with the counter.
    'while (i != textureDimensions(image, i & 1).x) { i++; }',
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

test('a limit stays as it is when the loop can end in another way', () => {
  // The counter may wrap in these and the loop still end, so a lower limit could stop it too early.
  for (const body of [
    'for (; i <= n; i++) { if (data[i & 3] == 7) { break; } }',
    'for (; i <= n; i++) { if (data[i & 3] == 7) { return; } }',
    'for (; i <= n; i++) { switch data[i & 3] { case 7: { return; } default: {} } }',
    'for (; i <= n; i++) { for (var k = 0u; k < 9; k++) { if (data[k] == 7) { return; } } }',
    'while (i <= n && data[i & 3] != 7) { i++; }',
    'loop { if (i > n) { break; } continuing { i++; break if data[i & 3] == 7; } }',
    'for (; i < n; i += 4) { if (data[i & 3] == 7) { break; } }',
  ]) assert.equal(counters(body), 1, body);
  // A `break` that leaves only a switch or an inner loop is no way out of this one.
  for (const body of [
    'for (; i <= n; i++) { switch data[i & 3] { case 7: { break; } default: {} } }',
    'for (; i <= n; i++) { for (var k = 0u; k < 9; k++) { if (data[k] == 7) { break; } } }',
  ]) assert.equal(counters(body), 0, body);
});

const RESULTS = Object.freeze(['f32', 'i32', 'u32', 'bool', 'vec2f', 'vec3u', 'vec4<bool>', 'mat3x2f', 'S', 'array<vec3f, 2>', 'array<S, 2>']);
// Each leaves its function only from inside a loop.
const SHAPES = Object.freeze([
  'loop { if (data[i] == 7) { return R; } i = i * 3 + data[1]; }',
  'loop { loop { i = i * 3; if (i == data[2]) { return R; } } }',
  'if (i > 3) { loop { if (data[i] == 7) { return R; } i += data[1]; } } else { return R; }',
  'switch i { case 1: { loop { if (data[i] == 7) { return R; } i += data[1]; } } default: { return R; } }',
  'loop { while (data[i] == 1) { i += data[3]; } return R; }',
]);
const returning = type => `
  struct S { a: vec3f, b: array<u32, 3>, c: mat2x2f }
  @group(0) @binding(0) var<storage, read_write> data: array<u32>;
  ${SHAPES.map((shape, k) => `fn f${k}(n: u32) -> ${type} { var i = n; ${shape.replaceAll('R', `${type}()`)} }
  fn g${k}(n: u32, same: ${type}) -> ${type} { var i = n; ${shape.replaceAll('R', 'same')} }`).join('\n')}
  @compute @workgroup_size(1) fn main() {
    ${SHAPES.map((_, k) => `_ = g${k}(data[${k}], f${k}(data[4]));`).join('\n')}
  }`;

test('a function that returns only from inside a counted loop returns a zero value after it', () => {
  for (const type of RESULTS) {
    const module = createWGSLModule(returning(type));
    assert.ok(module.valid, `${type}: ${module.messages[0]?.message}`);
    for (const text of [generateMSL(module, COMPUTE).msl, generateHLSL(module, COMPUTE).hlsl]) {
      // The last `return` of the first function stands after its loop.
      const start = text.search(/\bf_?\w*\([^;{]*\) \{/);
      const body = text.slice(start, text.indexOf('\n}', start));
      assert.match(body, /!= 4294967295u\) \{ break; \}\n\s*\}\n\s*return [^\n]+;$/, `${type}\n${body}`);
    }
  }
});

testUnless(noDXC)('DXC accepts functions that return only from inside a loop', () => {
  const folder = mkdtempSync(join(tmpdir(), 'doe-js-loops-'));
  try {
    for (const type of RESULTS) {
      const { hlsl, targetProfile = 'cs_6_0', entryPoint = 'doe_main' } = generateHLSL(createWGSLModule(returning(type)), COMPUTE);
      const source = join(folder, 'loops.hlsl');
      writeFileSync(source, hlsl);
      const { status, stderr } = spawnSync(DXC,
        ['-HV', '2021', '-T', targetProfile, '-E', entryPoint, '-Fo', join(folder, 'loops.dxil'), source], { encoding: 'utf8' });
      assert.equal(status, 0, `${type}: ${stderr}`);
    }
  } finally {
    rmSync(folder, { recursive: true });
  }
});
