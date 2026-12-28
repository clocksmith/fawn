// The compiler's public entry points: names, types, operators, bindings and the output for each target.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileWGSL, createWGSLModule, validateWGSL, WGSLError } from './wgsl.js';
import { compileWGSLToSPIRV } from './wgsl-spirv.js';
import { deviceTest } from './tests/frontend-fixture.js';
import { storageValues, vectorValues } from './tests/wgsl-vector-values.js';
import { storageStruct } from './tests/wgsl-storage-struct.js';
import { bitwise } from './tests/wgsl-bitwise.js';
import { integerDivision } from './tests/wgsl-integer-division.js';
import { workgroupMemory } from './tests/wgsl-workgroup-memory.js';
import { workgroupInputs } from './tests/wgsl-workgroup-inputs.js';
import { uniformArray } from './tests/wgsl-uniform-array.js';
import { dotProduct } from './tests/wgsl-dot-product.js';
import { compileWGSLToHLSL } from './wgsl-hlsl.js';

const scale = `
@group(0) @binding(0) var<storage, read> source: array<f32>;
@group(0) @binding(1) var<storage, read_write> dest: array<f32>;
@compute @workgroup_size(8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&source)) { return; }
  dest[id.x] = source[id.x] * 2.0;
}`;

const indexed = `
@binding(1) @group(0) var<storage, read_write> dst: array<u32>;
@group(0) @binding(0) var<storage> src: array<u32>;
@compute @workgroup_size(8) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  var value = src[i] * 3u + i;
  if (i == 0u || src[i] > 10u) { value = value + 9u; }
  dst[i] = value;
}`;

const signed = `
@group(2) @binding(4) var<storage, read_write> values: array<i32>;
@group(0) @binding(9) var<storage> unused: array<f32>;
@compute @workgroup_size(2, 3, 1)
fn first(@builtin(global_invocation_id) invocation: vec3u) {
  var x: i32;
  if (invocation.y != 0u && invocation.z <= 2u) {
    let i = invocation.x;
    x = -values[i] * 3i;
  } else {
    x = 7;
  }
  values[invocation.x] = max(x - 1i, -99i);
}
@compute @workgroup_size(1) fn main() { return; }`;

const control = `
@group(0) @binding(0) var<storage, read_write> data: array<f32>;
@compute @workgroup_size(16) fn main(@builtin(global_invocation_id) p: vec3u) {
  let i = p.x;
  let x = data[i];
  if (!(x >= 2.0f)) { data[i] = f32(i) / 2.0; return; }
  else { data[i] = min(x, 3.0) + f32(i32(i)); return; }
}`;

const nestedLoops = `
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(1) fn main() {
  var i = 0u;
  while (i < arrayLength(&data) && data[i] != 0u) {
    var j = 0u;
    while j < data[i] {
      j = j + 1u;
      if (j == 2u) { continue; }
      if (j == 5u) { break; }
      data[i] = data[i] - 1u;
    }
    i = i + 1u;
  }
  while i == 0u { return; }
}`;

const fixtures = [
  [dotProduct, 'main'],
  [nestedLoops, 'main'],
  [workgroupInputs, 'main'],
  [integerDivision, 'main'],
  [bitwise, 'main'],
  [vectorValues, 'main'],
  [scale, 'main'],
  [uniformArray, 'main'],
  [workgroupMemory, 'main'],
  [storageValues, 'main'],
  [storageStruct, 'main'],
  [indexed, 'main'],
  [signed, 'first'],
  [signed, 'main'],
  [control, 'main'],
].map(([shader, entry], index) => ({ shader, entry, label: `fixture ${index} (entry point ${entry})` }));

test('shader module validation resolves every declaration once and returns entry names in source order', () => {
  assert.deepEqual(validateWGSL(signed), ['first', 'main']);
  assert.deepEqual(validateWGSL(''), []);
  assert.deepEqual(validateWGSL(';'), []);
  assert.throws(
    () => validateWGSL(signed.replace('fn main() { return; }', 'fn main() { let y = unknown; }')),
    WGSLError,
  );
  assert.throws(() => compileWGSL(signed, 'absent'), WGSLError);
});

test('compute entry parameters are typed and unique by name and builtin', () => {
  assert.deepEqual(validateWGSL(workgroupInputs), ['main']);
  for (const [before, after] of [
    ['lane: u32', 'lane: vec3u'],
    ['group: vec3u', 'group: u32'],
    ['workgroup_id', 'local_invocation_id'],
    ['group: vec3u', 'lane: vec3u'],
    ['local_invocation_id)', 'local_invocation_id, global_invocation_id)'],
    ['local_invocation_id)', 'position)'],
  ]) {
    assert.throws(() => validateWGSL(workgroupInputs.replace(before, after)), WGSLError);
  }
  assert.match(compileWGSL(workgroupInputs).msl, /uint doe_local_invocation_index \[\[thread_index_in_threadgroup\]\]/);
  assert.match(compileWGSLToHLSL(workgroupInputs).hlsl, /uint local_invocation_index : SV_GroupIndex/);
});

test('constant integer division errors are detected before target emission', () => {
  for (const expr of [
    'gid.x / 0u', 'i32(gid.x) % (1 - 1)', '(-2147483647i - 1i) / -1i',
    '(-2147483647i - 1i) % -1i', '(-9223372036854775807 - 1) % -1',
  ]) {
    const code = `@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) gid: vec3u) {
      let result = ${expr};
    }`;
    assert.throws(() => validateWGSL(code), error =>
      error instanceof WGSLError && error.code === 'DOE_JS_WGSL_INVALID');
  }
});

test('bitwise operators respect WGSL grouping and operand types', () => {
  const check = expr => validateWGSL(`@compute @workgroup_size(1) fn main() { let v = ${expr}; }`);
  for (const expr of ['1 & 2 | 3', '1 + 2 & 3', '1 & 2 + 3', 'true ^ false', 'true | false && true',
    '1f & 2f', '~true', '~1f'])
    assert.throws(() => check(expr), WGSLError);
  for (const expr of ['1 & (2 | 3)', '(1 ^ 2) + 3', '~3u', '~3i', 'true | (false && true)'])
    assert.deepEqual(check(expr), ['main']);
});

test('bitcast keeps a value of the same type, and otherwise needs the same number of 32-bit words', () => {
  const messages = expression => createWGSLModule(
    `enable f16; @compute @workgroup_size(1) fn main() { var h = 1h; var h3 = vec3h(); var v = vec2f(); _ = ${expression}; }`,
    { features: ['shader-f16'] },
  ).messages.map(({ message }) => message);
  for (const valid of ['bitcast<f16>(h)', 'bitcast<vec3h>(h3)', 'bitcast<f16>(1h)', 'bitcast<vec4h>(v)']) {
    assert.deepEqual(messages(valid), [], valid);
  }
  for (const invalid of ['bitcast<u32>(h)', 'bitcast<vec3f>(h3)', 'bitcast<f32>(v)', 'bitcast<bool>(true)']) {
    assert.match(messages(invalid)[0] ?? '', /cannot bitcast/, invalid);
  }
});

test('vector constructors and swizzles reject invalid widths, types and components', () => {
  const check = expr => validateWGSL(`@compute @workgroup_size(1) fn main() { let v = ${expr}; }`);
  for (const expr of ['vec2u(1, 2, 3)', 'vec4f(vec2f(1))', 'vec3u(true)', 'vec2i(1u, 2i)',
    'vec4f().xg', 'vec2u().b', 'vec3<bool>().a', 'vec2f().xxxxx', 'vec2<f16>()', '1u / vec2u(1, 0).yy.x'])
    assert.throws(() => check(expr), WGSLError);
  for (const expr of ['vec2u().yyyy', 'vec4f(vec3f(1f), 2f).www', 'vec4<bool>(false).rgba',
    'vec4<i32>(vec2i(1), vec2i(2)).ab', 'vec3f(vec3f(1f))'])
    assert.deepEqual(check(expr), ['main']);
});

test('inferred vector constructors preserve abstract precision until a concrete type is required', () => {
  const code = `
    const wide = vec2(16777217, 4294967295);
    const_assert wide[0] == 16777217;
    const_assert wide[1] == 4294967295;
    const mixed = vec3(vec2(1, 2), 2.5);
    const_assert mixed[2] == 2.5;
    @compute @workgroup_size(1) fn main(@builtin(local_invocation_index) i: u32) {
      const zeros = vec4();
      const_assert zeros.w == 0;
      let data: vec4u = vec4(wide, vec2(i, 2));
      let asFloat: vec3f = mixed;
      let signedDefault = vec2(-1, 1);
      let both = vec2(vec3(1f).x, 7);
      let dynamicallyIndexed = data[i];
    }`;
  for (const compile of [compileWGSL, compileWGSLToHLSL, compileWGSLToSPIRV]) {
    assert.doesNotThrow(() => compile(code));
    for (const [from, to] of [
      ['vec2(i, 2)', 'vec2(i, 2i)'], ['vec2(i, 2)', 'vec2(i, 2.1)'],
      ['vec2(i, 2)', 'vec2(i, false)'], ['let data: vec4u', 'let data: vec4i'],
      ['let signedDefault = vec2(-1, 1)', 'let signedDefault = vec2(4294967295)'],
      ['zeros.w == 0', 'zeros.w == 1'], ['zeros.w == 0', 'i == 0u'],
      ['data[i]', 'data[4]'],
    ]) assert.throws(() => compile(code.replace(from, to)), WGSLError);
  }
});

test('storage structures resolve forward declarations and enforce named member access', () => {
  const code = `
    @group(1) @binding(2) var<storage, read_write> particles: Particles;
    @compute @workgroup_size(4) fn main() {
      particles.mass[0] = f32(arrayLength(&particles.mass));
    }
    struct Particles { mass: array<f32>, }
  `;
  assert.deepEqual(validateWGSL(code), ['main']);
  for (const invalid of ['particles[0]', 'particles.unknown[0]', 'particles.mass.x[0]']) {
    assert.throws(() => validateWGSL(code.replace('particles.mass[0]', invalid)), WGSLError);
  }
  assert.throws(() => validateWGSL(code.replace('Particles;', 'Missing;')), WGSLError);
});

test('bound arrays follow selected entry, stable bind coordinates and WGSL types', () => {
  const compute = compileWGSL(signed, 'first');
  assert.deepEqual(compute.bindings, [
    { group: 2, binding: 4, index: 0, access: 'read_write', type: 'i32' },
  ]);
  assert.deepEqual(compute.workgroupSize, [2, 3, 1]);
  assert.deepEqual(compileWGSL(signed).bindings, []);
  const reference = [
    { group: 0, binding: 0, index: 0, access: 'read', type: 'u32' },
    { group: 0, binding: 1, index: 1, access: 'read_write', type: 'u32' },
  ];
  assert.deepEqual(compileWGSL(indexed).bindings, reference);
  assert.deepEqual(compileWGSLToSPIRV(indexed).bindings, reference);
  assert.deepEqual(compileWGSLToHLSL(indexed).bindings, reference);
  const hlsl = compileWGSLToHLSL(signed, 'first');
  assert.match(hlsl.hlsl, /RWByteAddressBuffer \w+ : register\(u4, space2\)/);
  assert.match(hlsl.hlsl, /numthreads\(2, 3, 1\)/);
  assert.match(compileWGSLToHLSL(indexed).hlsl, /GetDimensions\(bytes\)/);
  assert.match(
    compileWGSLToHLSL(indexed).hlsl,
    /(?<!RW)ByteAddressBuffer \w+ : register\(t0, space0\)/,
  );
  assert.equal(hlsl.targetProfile, 'cs_6_0');
});

test('while resolves its boolean condition in the enclosing scope and rebinds body locals', () => {
  const source = `@compute @workgroup_size(1) fn main() {
    var x = 0u;
    while x < 3u {
      let x = x + 1u;
      if x == 1u { break; } else { continue; }
    }
    x = 4u;
  }`;
  const lines = compileWGSL(source).msl.split('\n').map(line => line.trim());
  const name = pattern => pattern.exec(lines.find(line => pattern.test(line)))[1];
  const outer = name(/^uint (x_\d+) = 0u;$/), inner = name(/^uint (x_\d+) = x_\d+ \+ 1u;$/);
  assert.notEqual(inner, outer);
  assert.ok(lines.includes(`for (; ${outer} < 3u; ) {`));
  assert.ok(lines.includes(`uint ${inner} = ${outer} + 1u;`));
  const branch = lines.indexOf(`if (${inner} == 1u) {`);
  assert.deepEqual(lines.slice(branch + 1, branch + 4), ['break;', '} else {', 'continue;']);
  assert.ok(lines.includes(`${outer} = 4u;`));
});

test('runtime array indices lower to guarded access; a nested comment cannot change the module', () => {
  const source = indexed.replace('let i', '/* nested /* still a comment */ ignored */ let i');
  const metal = compileWGSL(source).msl;
  assert.equal(metal, compileWGSL(indexed).msl);
  assert.match(metal, /buffer\(30\)/);
  // Every access goes through the last element at most, taken from the bound size of its own buffer.
  const accesses = [
    ...metal.matchAll(/\(\*doe\.(\w+?)_\d+\)\.items\[min\(\w+, \(\(doe\.sizes\[(\d)\] \/ 4u\) - 1u\)\)\]/g),
  ];
  assert.deepEqual(accesses.map(([, name, slot]) => [name, slot]), [['src', '0'], ['src', '0'], ['dst', '1']]);
  assert.equal(metal.split('.items[').length - 1, accesses.length);
  assert.deepEqual(compileWGSLToSPIRV(source).spirv, compileWGSLToSPIRV(indexed).spirv);
});

test('invalid or unsupported shaders produce a source diagnostic on every target', () => {
  const rejected = [
    dotProduct.replace('while i < 4u', 'while i'),
    dotProduct.replace('dst[id.x] = sum;', 'dst[id.x] = x;'),
    dotProduct.replace('var i = 0u;', 'let i = 0u;'),
    dotProduct.replace('while i < 4u', 'while x < 4u'),
    dotProduct.replace('dst[id.x] = sum;', 'break;'),
    dotProduct.replace('dst[id.x] = sum;', 'if true { continue; }'),
    scale.replace('read_write', 'read'),
    scale.replace('@binding(1)', '@binding(0)'),
    scale.replace('vec3u', 'f32'),
    scale.replace('id.x', 'id.w'),
    scale.replace('* 2.0', '* 2u'),
    scale.replace('arrayLength(&source)', 'arrayLength(source)'),
    scale.replace('source[id.x]', 'source[2.5]'),
    scale.replace('dest[id.x] =', 'let q = 1u; q ='),
    scale.replace('* 2.0', '* unknown'),
    scale.replace('id.x >= arrayLength(&source)', 'true || false && true'),
    scale.replace('id.x >= arrayLength(&source)', 'id.x < 3u == true'),
    scale.replace('source[id.x] * 2.0', 'source[id.x]++2.0'),
    scale.replace('@compute', '@fragment'),
    scale.replace('@workgroup_size(8)', '@workgroup_size(0)'),
    scale.replace('source[id.x] * 2.0', '1.0 / f32(0u)'),
    scale.replace('dest[id.x] = source[id.x] * 2.0;', 'let f32 = 1u; let q: f32 = 1.0;'),
    scale.replace('fn main', 'fn class'),
    scale.replace('fn main', 'fn __shader'),
    scale.replace('source[id.x] * 2.0', 'vec4f(1.0)'),
    scale + '/* unterminated',
    scale.replace('dest[id.x] = source[id.x] * 2.0;', 'let q: u32 = 4294967296;'),
    scale.replace('dest[id.x] = source[id.x] * 2.0;', 'let q = 1u / 0u;'),
    scale.replace(
      'dest[id.x] = source[id.x] * 2.0;',
      'let q = ' + '('.repeat(100000) + '1u' + ')'.repeat(100000) + ';', // Refused instead of overflowing the stack.
    ),
  ];
  // `--` is no valid token inside an expression, so WGSL reads two minus signs there.
  assert.deepEqual(validateWGSL(scale.replace('source[id.x] * 2.0', 'source[id.x]--2.0')), ['main']);
  for (const compile of [compileWGSL, compileWGSLToSPIRV, compileWGSLToHLSL])
    for (const source of rejected)
      assert.throws(
        () => compile(source),
        (error) =>
          error instanceof WGSLError &&
          /^DOE_JS_WGSL_(INVALID|UNSUPPORTED)$/.test(error.code) &&
          error.line > 0 &&
          error.column > 0,
      );
});

function run(label, program, args) {
  const result = spawnSync(program, args, { encoding: 'utf8' });
  if (result.error) throw new Error(`${label}\n${result.error.message}`, { cause: result.error });
  if (result.status !== 0) {
    const reason = result.signal ?? `exit code ${result.status}`;
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
    assert.fail(`${program} failed on ${label} with ${reason}\n${output}`);
  }
  return result.stdout;
}
function tempCheck(check) {
  const directory = mkdtempSync(join(tmpdir(), 'doe-wgsl-'));
  try {
    check(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function hostTest(name, { skip }, fn) {
  return skip ? test.skip(name, fn) : test(name, fn);
}

const metalCompiler =
  process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'metal'], { encoding: 'utf8' });
const available = (executable) => spawnSync(executable, ['--version']).error?.code !== 'ENOENT';
const hasSpirvTools = available('spirv-val');
const dxc = process.env.DOE_JS_DXC ?? 'dxc';
const glslang = process.env.DOE_JS_GLSLANG ?? 'glslangValidator';

hostTest(
  'all Metal fixtures compile to Apple intermediate representation',
  { skip: metalCompiler?.status !== 0 },
  () => {
    tempCheck((directory) => {
      for (const { shader, entry, label } of fixtures) {
        const source = join(directory, 'shader.metal'),
          object = join(directory, 'shader.air');
        writeFileSync(source, compileWGSL(shader, entry).msl);
        run(label, metalCompiler.stdout.trim(), ['-c', source, '-o', object]);
        assert.ok(readFileSync(object).length > 0, label);
      }
    });
  },
);

hostTest(
  'all Vulkan modules satisfy the Vulkan 1.1 SPIR-V validator',
  { skip: !hasSpirvTools },
  () => {
    tempCheck((directory) => {
      for (const { shader, entry, label } of fixtures) {
        const path = join(directory, 'shader.spv');
        const { spirv } = compileWGSLToSPIRV(shader, entry);
        writeFileSync(path, new Uint8Array(spirv.buffer));
        run(label, 'spirv-val', ['--target-env', 'vulkan1.1', path]);
      }
    });
  },
);

hostTest(
  'the native DXC finalizer compiles HLSL to a DXIL container',
  { skip: !process.env.DOE_JS_DXC && !available(dxc) },
  () => {
    tempCheck((directory) => {
      for (const { shader, entry, label } of fixtures) {
        const { hlsl, targetProfile, entryPoint } = compileWGSLToHLSL(shader, entry);
        const source = join(directory, 'shader.hlsl');
        const object = join(directory, 'shader.dxil');
        writeFileSync(source, hlsl);
        run(label, dxc, ['-HV', '2021', '-T', targetProfile, '-E', entryPoint, '-Fo', object, source]);
        const container = readFileSync(object);
        assert.equal(container.subarray(0, 4).toString(), 'DXBC', label);
        assert.ok(container.includes(Buffer.from('DXIL')), label);
        assert.match(run(label, dxc, ['-dumpbin', object]), /doe_main/, label);
      }
    });
  },
);

hostTest(
  'glslang independently compiles emitted HLSL for Vulkan',
  { skip: !hasSpirvTools || (!process.env.DOE_JS_GLSLANG && !available(glslang)) },
  () => {
    tempCheck((directory) => {
      for (const { shader, entry, label } of fixtures) {
        const { hlsl, entryPoint } = compileWGSLToHLSL(shader, entry);
        const source = join(directory, 'shader.comp.hlsl');
        const object = join(directory, 'shader.spv');
        writeFileSync(source, hlsl);
        run(label, glslang, [
          '-D',
          '-V',
          '--target-env',
          'vulkan1.1',
          '-S',
          'comp',
          '-e',
          entryPoint,
          '-o',
          object,
          source,
        ]);
        run(label, 'spirv-val', ['--target-env', 'vulkan1.1', object]);
      }
    });
  },
);

// The dispatch runs past the end of both arrays. WGSL 6.5.7 lets a load there return any value of the buffer or zero,
// and a store there change any element or none, so those words have a set of right answers. The others have one.
deviceTest('arithmetic is exact inside both arrays and stays in the buffer past their end', async device => {
  const module = device.createShaderModule({ code: indexed });
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module, entryPoint: 'main' },
  });
  const input = device.createBuffer({ size: 20, usage: 0x80 | 0x08 });
  const output = device.createBuffer({ size: 32, usage: 0x80 | 0x04 });
  const readback = device.createBuffer({ size: 32, usage: 0x01 | 0x08 });
  const source = Uint32Array.of(0xffffffff, 7, 0, 11, 42);
  device.queue.writeBuffer(input, 0, source);
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: input } },
      { binding: 1, resource: { buffer: output } },
    ],
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(2);
  pass.end();
  encoder.copyBufferToBuffer(output, 0, readback, 0, 32);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(1);
  const words = [...new Uint32Array(readback.getMappedRange())];
  assert.deepEqual(words.slice(0, source.length), [6, 22, 2, 45, 139]);
  const stored = index => [...source, 0].map(value => (value * 3 + index + (value > 10 ? 9 : 0)) >>> 0);
  const strayStores = [8, 9, 10, 11, 12, 13, 14, 15].flatMap(stored);
  for (let index = source.length; index < words.length; index++) {
    assert.ok([...stored(index), ...strayStores].includes(words[index]), `word ${index} is ${words[index]}`);
  }
  readback.unmap();
  input.destroy();
  output.destroy();
  readback.destroy();
});
