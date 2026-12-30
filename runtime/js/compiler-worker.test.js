// A WGSL compiler in a thread of its own: the same answers as the compiler of the process, its errors, and its end. The
// tests with a device run where this machine has Direct3D 12.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_COMPILER } from './compiler-local.js';
import { openCompilerWorker } from './compiler-worker.js';
import { GPUBufferUsage, GPUMapMode } from './gpu-constants.js';
import { createGPU, resolveHost } from './provider.js';
import { testUnless } from './tests/test-unless.js';
import { generateHLSL } from './wgsl.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SOURCE = /^wgsl(?:-[a-z0-9-]+)?\.js$/;
const { MAP_READ, COPY_SRC, COPY_DST, STORAGE } = GPUBufferUsage;
const compute = { stage: 'compute', entryPoint: 'main', constants: Object.create(null) };
const writes = (value) => `@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(1) fn main() { out[0] = ${value}; }`;

const test = testUnless(typeof nodeModule.registerHooks === 'function' ? '' : 'this host has no module.registerHooks');

function filesOf(folder) {
  return Object.fromEntries(readdirSync(folder).filter(name => SOURCE.test(name))
    .map(name => [name, createHash('sha256').update(readFileSync(join(folder, name))).digest('hex')]));
}

/** Run `body` with a compiler of this folder's files after `change(text of wgsl.js)`. */
async function withCompiler(body, change = null, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'doe-compiler-'));
  try {
    for (const name of Object.keys(filesOf(HERE))) copyFileSync(join(HERE, name), join(folder, name));
    if (change) writeFileSync(join(folder, 'wgsl.js'), change(readFileSync(join(folder, 'wgsl.js'), 'utf8')));
    const compiler = await openCompilerWorker({ folder, files: filesOf(folder), ...options });
    try {
      return await body(compiler, folder);
    } finally {
      await compiler.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Replace createWGSLModule() for shaders that contain `mark`. */
const onMark = (mark, statement) => text => text.replace("export { createWGSLModule, reflectWGSL } from './wgsl-module.js';",
  `import { createWGSLModule as create } from './wgsl-module.js';
export { reflectWGSL } from './wgsl-module.js';
export function createWGSLModule(code, options) { if (code.includes('${mark}')) { ${statement} } return create(code, options); }`);

test('gives the same modules, reflections and HLSL as the compiler of the process', () => withCompiler(compiler => {
  const code = `override size: u32 = 4; struct Item { a: vec3f, b: array<u32, 3> }
@group(0) @binding(0) var<storage, read_write> out: array<Item>; @group(1) @binding(2) var<uniform> item: Item;
var<workgroup> cells: array<array<u32, 4>, 8>;
@compute @workgroup_size(size) fn main(@builtin(local_invocation_index) i: u32) { cells[i / 4][i % 4] = i; out[i] = item; }
@vertex fn vs(@location(3) p: vec4f) -> @builtin(position) vec4f { return p; }`;
  const own = compiler.createModule(code), local = LOCAL_COMPILER.createModule(code);
  assert.deepEqual({ ...own }, { ...local });
  const sized = { ...compute, constants: Object.assign(Object.create(null), { size: 7 }) };
  for (const stage of [compute, sized, { ...compute, stage: 'vertex', entryPoint: 'vs' }]) {
    assert.deepEqual(compiler.reflect(own, stage), LOCAL_COMPILER.reflect(local, stage));
    assert.deepEqual(compiler.generateHLSL(own, stage, {}), generateHLSL(local, stage, {}));
  }
}));

test('reports the errors of a shader as the compiler of the process does', () => withCompiler(compiler => {
  const code = '@compute fn main() { let x: u32 = 1.5; }';
  assert.deepEqual({ ...compiler.createModule(code) }, { ...LOCAL_COMPILER.createModule(code) });
  const caught = (used, module) => {
    try {
      used.reflect(module, { ...compute, constants: { missing: 1 } });
    } catch (error) {
      return error;
    }
    return assert.fail('no error');
  };
  const own = caught(compiler, compiler.createModule(writes(1))), local = caught(LOCAL_COMPILER, LOCAL_COMPILER.createModule(writes(1)));
  assert.ok(compiler.isShaderError(own) && LOCAL_COMPILER.isShaderError(local));
  for (const field of ['name', 'message', 'code', 'line', 'column', 'offset']) assert.equal(own[field], local[field], field);
}));

for (const [thrown, reported] of [["new RangeError('on purpose')", 'RangeError: on purpose'], ['null', 'null'],
  ['undefined', 'undefined'], ["Symbol('odd')", 'Symbol(odd)']]) {
  test(`a compiler that throws ${thrown} gives an internal error, and the next shader still works`, () => withCompiler(compiler => {
    assert.throws(() => compiler.createModule('// broken'), error => error.code === 'DOE_JS_INTERNAL' &&
      error.message.includes(`the WGSL compiler failed: ${reported}`) && !compiler.isShaderError(error));
    assert.equal(compiler.createModule(writes(1)).valid, true);
  }, onMark('broken', `throw ${thrown};`)));
}

test('a module belongs to the compiler that made it', () => withCompiler(compiler => {
  assert.throws(() => compiler.reflect(LOCAL_COMPILER.createModule(writes(1)), compute), /expected a module of this compiler/);
  assert.throws(() => LOCAL_COMPILER.reflect(compiler.createModule(writes(1)), compute), /expected a module/);
}));

for (const [name, statement] of [['exits', 'process.exit(0);'],
  ['runs out of memory', 'const all = []; for (;;) all.push(new Array(1e6).fill(all.length));']]) {
  test(`a call ends when the thread ${name}`, () => withCompiler(compiler => {
    const module = compiler.createModule(writes(1));
    assert.throws(() => compiler.createModule('// fatal'), /the WGSL compiler ended without an answer/);
    assert.throws(() => compiler.reflect(module, compute), /the WGSL compiler ended without an answer/);
  }, onMark('fatal', statement), { heapLimitMB: 128 }));
}

test('no call reaches a closed compiler', () => withCompiler(async compiler => {
  await compiler.close();
  assert.throws(() => compiler.createModule(writes(1)), /the WGSL compiler was closed/);
}));

test('a file outside the compiler cannot pass for one of its files', () => assert.rejects(
  withCompiler(() => assert.fail('it started'), text => `import 'data:,0123456789wgsl-lex.js';\n${text}`), /has no file data:/));

test('refuses files other than the listed ones', () => withCompiler(async (_, folder) => {
  const files = filesOf(folder);
  await assert.rejects(openCompilerWorker({ folder, files: { ...files, '../wgsl.js': files['wgsl.js'] } }), /not the name of a compiler file/);
  await assert.rejects(openCompilerWorker({ folder, files: { ...files, 'wgsl.js': '0'.repeat(64) } }), /wgsl\.js has the SHA-256/);
  const { 'wgsl-lex.js': _removed, ...incomplete } = files;
  await assert.rejects(openCompilerWorker({ folder, files: incomplete }), /did not start: the compiler has no file \.\/wgsl-lex\.js/);
}));

for (const [name, line, message] of [['throws', "throw new Error('on purpose');", /did not start: on purpose/],
  ['reads something else', "import 'node:fs';", /did not start: the compiler has no file node:fs/],
  ['lacks a function', null, /did not start/]]) {
  test(`a compiler that ${name} does not start`, () => assert.rejects(withCompiler(() => assert.fail('it started'),
    text => (line ? `${line}\n${text}` : text.replace("export { generateHLSL } from './wgsl-hlsl.js';", ''))), message));
}

// === With a device ===

function skipReason() {
  if (typeof nodeModule.registerHooks !== 'function') return 'this host has no module.registerHooks';
  try {
    resolveHost({ backend: 'd3d12' });
    return '';
  } catch (error) {
    return error.message;
  }
}
const deviceTest = testUnless(skipReason());

/** Run `body` with a device whose shaders go through `compiler`. */
async function withDevice(compiler, body) {
  const adapter = await createGPU({ backend: 'd3d12', wgslCompiler: compiler }).requestAdapter();
  const device = await adapter.requestDevice();
  try {
    return await body(device);
  } finally {
    device.destroy();
  }
}

async function firstWord(device, code, isAsync) {
  const buffer = device.createBuffer({ size: 4, usage: STORAGE | COPY_SRC });
  const read = device.createBuffer({ size: 4, usage: MAP_READ | COPY_DST });
  const descriptor = { layout: 'auto', compute: { module: device.createShaderModule({ code }) } };
  const pipeline = isAsync ? await device.createComputePipelineAsync(descriptor) : device.createComputePipeline(descriptor);
  const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] }));
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(buffer, 0, read, 0, 4);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  return new Uint32Array(read.getMappedRange())[0];
}

deviceTest('a device uses the compiler it was given, for both ways to create a pipeline', () => withCompiler(
  compiler => withDevice(compiler, async device => {
    assert.equal(await firstWord(device, writes('41u'), false), 42);
    assert.equal(await firstWord(device, writes('41u'), true), 42);
  }),
  text => text.replace("export { createWGSLModule, reflectWGSL } from './wgsl-module.js';",
    `import { createWGSLModule as create } from './wgsl-module.js';
export { reflectWGSL } from './wgsl-module.js';
export const createWGSLModule = (code, options) => create(code.replace('41u', '42u'), options);`),
));

deviceTest('null means no other compiler', () => withDevice(null, async device => {
  assert.equal(await firstWord(device, writes('41u'), false), 41);
}));

deviceTest('a compiler that ended gives an internal error and leaves the device alive', () => withCompiler(
  compiler => withDevice(compiler, async device => {
    const module = device.createShaderModule({ code: writes('5u') });
    await compiler.close();
    device.pushErrorScope('internal');
    const refused = device.createShaderModule({ code: writes('6u') });
    assert.match((await device.popErrorScope()).message, /the WGSL compiler was closed/);
    assert.deepEqual([...(await refused.getCompilationInfo()).messages], []);
    device.pushErrorScope('internal');
    device.createComputePipeline({ layout: 'auto', compute: { module } });
    assert.match((await device.popErrorScope()).message, /the WGSL compiler was closed/);
    await assert.rejects(device.createComputePipelineAsync({ layout: 'auto', compute: { module } }), { name: 'GPUPipelineError', reason: 'internal' });
    await device.queue.onSubmittedWorkDone();
  }),
));

test('only Direct3D 12 accepts a compiler in a thread', () => withCompiler(compiler => {
  const other = process.platform === 'darwin' ? 'metal' : 'vulkan';
  assert.throws(() => createGPU({ backend: other, wgslCompiler: compiler }));
}));
