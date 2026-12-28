// The shader cache on disk: stored results equal fresh ones, and nothing that goes wrong with a file is ever seen.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync,
  utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { ShaderStore, storeDirectory } from './shader-store.js';
import { MARGIN_MS, SOURCES, placeOf, readIdentity } from './shader-store-identity.js';
import { C_ARTIFACT, C_HLSL_ARTIFACT, MARK, MARK_OFFSET, PREFIX, trimFolder } from './shader-store-limit.js';
import { createAdapter } from './d3d12-adapter.js';
import { BUILD_AT, HEADER_AT, HEADER_BYTES } from './d3d12-compiler.js';
import { FakeD3D12 } from './tests/d3d12-fake.js';
import { computeSetup, createBuffer, wgslStage } from './tests/d3d12-fixture.js';
import { skipReason } from './tests/frontend-fixture.js';
import { testUnless } from './tests/test-unless.js';
import { graphics, interpolatedGraphics } from './tests/wgsl-graphics.js';
import { spirvTarget } from './wgsl-spirv-target.js';
import {
  HLSL_TARGET, MSL_TARGET, SPIRV_ROBUST_TARGET, SPIRV_TARGET,
  createWGSLModule, generateHLSL, generateMSL, generateSPIRV, reflectWGSL,
} from './wgsl.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPOSITORY = join(HERE, '../..');
const KERNELS = ['bench/inference-pipeline/kernels', 'bench/kernels'].map(name => join(REPOSITORY, name));
const DAY_SECONDS = 24 * 60 * 60;
const WAIT_MS = 5;
const DEADLINE_MS = 20_000;
const SMALL = '@group(0) @binding(0) var<storage, read_write> data: array<f32>;\n' +
  'override scale = 1.0;\n@compute @workgroup_size(1) fn main() { data[0] = scale; }';
const MAIN = { stage: 'compute', entryPoint: 'main' };

/** Run `body` with an empty folder, which is removed afterwards. */
async function withFolder(body) {
  const folder = mkdtempSync(join(tmpdir(), 'doe-shader-store-'));
  try {
    await body(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const pause = ms => new Promise(resolve => { setTimeout(resolve, ms); });
async function until(condition, what) {
  const end = Date.now() + DEADLINE_MS;
  while (!condition()) {
    assert.ok(Date.now() < end, `no ${what} in time`);
    await pause(WAIT_MS);
  }
}
const entriesIn = folder => readdirSync(folder).filter(name => name.startsWith(PREFIX) && name.endsWith('.bin'));

/** A store as a new process would have it. `saved` lists the entries it was asked to write. */
function newStore(folder, identity = 'a version') {
  const store = new ShaderStore(folder, identity), saved = [];
  return { entry: (...args) => store.entry(...args), save: entry => { saved.push(entry.key); store.save(entry); }, saved };
}

/** Everything that the frontend and the drivers read. */
function resultsOf(code, target, store, features = ['shader-f16', 'subgroups']) {
  const module = createWGSLModule(code, { features, target, store });
  const outcome = make => {
    try {
      return make();
    } catch (error) {
      return { error: error.message, name: error.name };
    }
  };
  const stages = module.entryPoints.map(({ name, stage }) => {
    const selected = { stage, entryPoint: name, constants: undefined };
    const fragmentOptions = stage === 'fragment' ? { sampleMask: 1, depthRangeSlot: 28 } : {};
    const vertexOptions = stage === 'vertex' ? [{ interstageMask: 1 }, { interstageMask: 0, snorm10Mask: 1 }] : [];
    const generate = {
      [SPIRV_TARGET.name]: () => [generateSPIRV(module, selected)],
      [SPIRV_ROBUST_TARGET.name]: () => [generateSPIRV(module, selected)],
      [MSL_TARGET.name]: () => [
        generateMSL(module, selected),
        generateMSL(module, selected, { slot: (group, binding) => group * 8 + binding }),
        generateMSL(module, selected, { slot: (group, binding) => 20 - binding, ...fragmentOptions }),
      ],
      [HLSL_TARGET.name]: () => [{}, ...vertexOptions].map(options => generateHLSL(module, selected, options)),
    }[target.name];
    return { reflection: outcome(() => reflectWGSL(module, selected)), outputs: outcome(generate) };
  });
  return { module, stages };
}

/** Which objects inside a value are frozen, in a fixed order. */
function frozenParts(value, path = '') {
  if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return [];
  return [`${path} ${Object.isFrozen(value)}`, ...Object.keys(value).flatMap(key => frozenParts(value[key], `${path}.${key}`))];
}

function shaders() {
  const kernels = KERNELS.filter(existsSync).flatMap(folder => readdirSync(folder).filter(name => name.endsWith('.wgsl'))
    .map(name => readFileSync(join(folder, name), 'utf8')));
  return [SMALL, graphics, interpolatedGraphics, ...kernels];
}

test('the shader store does not consume the application random sequence', () => withFolder(async folder => {
  const random = Math.random;
  Math.random = () => { throw new Error('shader cache consumed application randomness'); };
  try {
    const compile = () => generateSPIRV(createWGSLModule(SMALL, { store: newStore(folder) }), MAIN);
    const fresh = compile();
    await until(() => entriesIn(folder).length === 1, 'stored shader');
    assert.deepEqual(compile(), fresh);
  } finally {
    Math.random = random;
  }
}));

test('a stored result equals a fresh one, for every target', async () => {
  for (const target of [SPIRV_TARGET, SPIRV_ROBUST_TARGET, MSL_TARGET, HLSL_TARGET]) {
    await withFolder(async folder => {
      const sources = [...new Set(shaders())];
      const fresh = sources.map(code => resultsOf(code, target, null));
      const first = newStore(folder);
      sources.forEach((code, i) => assert.deepStrictEqual(resultsOf(code, target, first), fresh[i]));
      await until(() => entriesIn(folder).length === new Set(first.saved).size, 'entries');
      assert.ok(first.saved.length > 0);
      const second = newStore(folder);
      sources.forEach((code, i) => {
        const again = resultsOf(code, target, second);
        assert.deepStrictEqual(again, fresh[i]);
        assert.deepEqual(frozenParts(again), frozenParts(fresh[i]));
      });
      assert.deepEqual(second.saved, [], 'nothing was generated again');
    });
  }
});

test('what the name of an entry is made from', () => {
  const names = [false, true].flatMap(boundsBuffers => ['XY', 'XYZ', 'XYZW'].map(positionAtSample =>
    spirvTarget({ boundsBuffers, positionAtSample }).name));
  assert.equal(new Set([...names, MSL_TARGET.name, HLSL_TARGET.name]).size, names.length + 2, 'a target is known by its name');
  const keys = [
    ['a version', 'wgsl', ['a', 'b']], ['another', 'wgsl', ['a', 'b']], ['a version', 'dxil', ['a', 'b']],
    ['a version', 'wgsl', ['ab', '']], ['a version', 'wgsl', ['a', 'b', '']], ['a version', 'wgsl', ['a', '\ud800']],
    ['a version', 'wgsl', ['a', '\ufffd']],
  ].map(([identity, kind, texts]) => newStore('/nowhere', identity).entry(kind, texts).key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.every(key => /^[0-9a-f]{64}$/.test(key)));
});

test('a damaged file counts as missing', () => withFolder(async folder => {
  const store = newStore(folder);
  const entry = store.entry('wgsl', ['text']);
  entry.value = { words: Uint32Array.of(1, 2), special: [-0, NaN, Infinity, undefined, 1n], map: new Map([['a', { b: null }]]) };
  store.save(entry);
  await until(() => entriesIn(folder).length === 1, 'entry');
  const path = join(folder, entriesIn(folder)[0]), whole = readFileSync(path);
  const read = () => newStore(folder).entry('wgsl', ['text']).value;
  assert.deepStrictEqual(read(), entry.value);
  for (let i = 0; i < whole.length; i++) {
    const damaged = Buffer.from(whole);
    damaged[i] ^= 1 << (i % 8);
    writeFileSync(path, damaged);
    assert.equal(read(), null, `byte ${i}`);
    writeFileSync(path, whole.subarray(0, i));
    assert.equal(read(), null, `only ${i} bytes`);
  }
  writeFileSync(path, Buffer.concat([whole, Buffer.alloc(1)]));
  assert.equal(read(), null, 'one byte more');
  // A whole entry under the name of another.
  const other = newStore(folder).entry('wgsl', ['other text']);
  writeFileSync(join(folder, `${PREFIX}${other.key}.bin`), whole);
  assert.equal(newStore(folder).entry('wgsl', ['other text']).value, null);
  writeFileSync(path, whole);
  assert.deepStrictEqual(read(), entry.value);
}));

test('errors and warnings are the compiler\'s own each time, and no shader with one is stored', () => withFolder(async folder => {
  const derivative = severity => `diagnostic(${severity}, derivative_uniformity);
    @fragment fn main(@location(0) x: f32) { if (x > 0) { _ = dpdx(x); } }`;
  for (const code of ['nonsense', derivative('error'), derivative('warning'), derivative('info')]) {
    for (let round = 0; round < 2; round++) {
      const store = newStore(folder);
      const { module, stages } = resultsOf(code, SPIRV_TARGET, store);
      assert.ok(module.messages.length > 0);
      assert.deepStrictEqual({ module, stages }, resultsOf(code, SPIRV_TARGET, null));
      assert.deepEqual(store.saved, []);
    }
  }
  // An error in the constants of a pipeline, of a shader that is stored.
  const store = newStore(folder);
  generateSPIRV(createWGSLModule(SMALL, { store }), MAIN);
  await until(() => entriesIn(folder).length === 1, 'entry');
  for (const constants of [{ unknown: 1 }, { scale: Infinity }, { scale: 1e300 }]) {
    const message = with_ => {
      try {
        reflectWGSL(createWGSLModule(SMALL, { store: with_ }), { ...MAIN, constants });
      } catch (error) {
        return [error.name, error.message, error.line, error.column];
      }
      return assert.fail('no error');
    };
    assert.deepEqual(message(newStore(folder)), message(null));
  }
}));

test('constants: each value has its own result, and only the first sixteen are stored', () => withFolder(async folder => {
  const store = newStore(folder);
  const module = createWGSLModule(SMALL, { store });
  const generate = (from, scale) => {
    const stage = { ...MAIN, constants: { scale } };
    return [reflectWGSL(from, stage), generateSPIRV(from, stage)];
  };
  const plain = createWGSLModule(SMALL);
  assert.notDeepEqual(generate(plain, 0.5), generate(plain, 0.25));
  const zero = generate(plain, 0), negativeZero = generate(plain, -0);
  assert.notDeepEqual(zero, negativeZero, '-0 is another constant than 0');
  assert.deepEqual([generate(module, 0), generate(module, -0)], [zero, negativeZero]);
  for (let i = 1; i < 40; i++) assert.deepEqual(generate(module, i), generate(plain, i));
  assert.equal(store.saved.length, 16);
  await until(() => entriesIn(folder).length === 1, 'entry');
  const { value } = newStore(folder).entry('wgsl', [SPIRV_TARGET.name, '', SMALL]);
  assert.ok(value.outputs.size <= 16 && value.reflections.size <= 16);
  const next = createWGSLModule(SMALL, { store: newStore(folder) });
  for (let i = 0; i < 40; i++) assert.deepEqual(generate(next, i), generate(plain, i));
}));

test('equal shaders of one process share an entry, so none loses a stage of the other', () => withFolder(async folder => {
  const code = '@vertex fn v() -> @builtin(position) vec4f { return vec4f(); } @fragment fn f() {}';
  const store = newStore(folder);
  const stages = [{ stage: 'vertex', entryPoint: 'v' }, { stage: 'fragment', entryPoint: 'f' }];
  for (const stage of stages) generateSPIRV(createWGSLModule(code, { store }), stage);
  await until(() => entriesIn(folder).length === 1, 'entry');
  const later = newStore(folder);
  for (const stage of stages) generateSPIRV(createWGSLModule(code, { store: later }), stage);
  assert.deepEqual(later.saved, []);
}));

test('a folder that cannot be used changes nothing', async () => {
  await withFolder(async folder => {
    const file = join(folder, 'file'), closed = join(folder, 'closed');
    writeFileSync(file, '');
    mkdirSync(closed);
    chmodSync(closed, 0o500);
    const expected = resultsOf(SMALL, SPIRV_TARGET, null);
    for (const directory of [file, join(file, 'below'), closed, join(closed, 'below')]) {
      const store = newStore(directory);
      assert.deepStrictEqual(resultsOf(SMALL, SPIRV_TARGET, store), expected);
      await pause(WAIT_MS * 10); // an unhandled rejection would end the process
      assert.deepStrictEqual(resultsOf(SMALL, SPIRV_TARGET, store), expected);
    }
    chmodSync(closed, 0o700);
  });
  assert.equal(storeDirectory({ DOE_SHADER_CACHE_DIR: '', HOME: '/home/user', LOCALAPPDATA: 'C:\\a' }), null, 'switched off');
  assert.equal(storeDirectory({}), null, 'no place for it');
  assert.equal(storeDirectory({ HOME: '', LOCALAPPDATA: '' }), null);
  assert.match(storeDirectory({ HOME: '/home/user', LOCALAPPDATA: 'C:\\a' }), /doe.c_shader_translation_cache_v1$/);
});

// === The code that DXC makes ===

test('code from DXC is stored, and DXC is loaded only for other code', () => withFolder(async folder => {
  const cache = join(folder, 'cache'), dxcPath = join(folder, 'dxcompiler.dll');
  const install = version => {
    const file = Buffer.alloc(HEADER_BYTES);
    file.writeUInt32LE(64, HEADER_AT);
    file.writeUInt32LE(version, 64 + BUILD_AT[0]);
    writeFileSync(dxcPath, file);
  };
  mkdirSync(cache);
  install(1);
  /** Make a pipeline, as a new process would or in the same one again, and say what it took. */
  const run = async (body, { checksum, whileOpen = () => {}, isNewProcess = true } = {}) => {
    if (isNewProcess) FakeD3D12.loadedFiles.clear();
    const fake = Object.assign(new FakeD3D12(), { checksum }), adapter = createAdapter(fake, { dxcPath });
    const store = newStore(cache);
    adapter.shaderStore = store;
    whileOpen();
    const driver = adapter.openDevice({ features: new Set(), limits: adapter.limits, onLost: assert.fail });
    const before = entriesIn(cache).length;
    const hlsl = await body(driver, fake);
    if (store.saved.length) await until(() => entriesIn(cache).length === before + store.saved.length, 'entry');
    await driver.close();
    return { loads: fake.dxcLoads ?? 0, saved: store.saved.length, hlsl };
  };
  const codeOf = (fake, { handle }) => fake.get(handle, 'pipeline').hlsl;
  const make = text => (driver, fake) => codeOf(fake, computeSetup(driver, text, [{ buffer: createBuffer(driver, 16) }]).pipeline);
  const makeLater = text => async (driver, fake) => {
    const { pipelineLayout: layout } = computeSetup(driver, SMALL.replace('1.0', '9.0'), [{ buffer: createBuffer(driver, 16) }]);
    return codeOf(fake, await driver.createComputePipelineAsync({ label: '', layout, compute: wgslStage(createWGSLModule(text), 'compute', 'main') }));
  };

  const first = await run(make(SMALL));
  assert.match(first.hlsl, /RWByteAddressBuffer|RWStructuredBuffer/);
  assert.deepEqual([first.loads, first.saved], [1, 1]);
  assert.deepEqual(await run(make(SMALL)), { loads: 0, saved: 0, hlsl: first.hlsl });

  const other = SMALL.replace('scale;', 'scale * 2.0;');
  const later = await run(makeLater(other));
  assert.deepEqual([later.loads, later.saved], [1, 2]);
  assert.deepEqual(await run(makeLater(other)), { loads: 0, saved: 0, hlsl: later.hlsl });

  // A process that has the first DXC gets it again for another device, but the entry would name the second.
  assert.equal((await run(make(SMALL.replace('1.0', '5.0')))).saved, 1);
  install(2);
  const again = await run(make(SMALL.replace('1.0', '2.0')), { isNewProcess: false });
  assert.deepEqual([again.loads, again.saved], [1, 0]);
  assert.deepEqual(await run(make(SMALL)), { ...first, loads: 1, saved: 1 });
  // Exchanged after the entry was looked up, by one that a process has not loaded yet.
  const exchanged = await run(make(SMALL.replace('1.0', '3.0')), { whileOpen: () => install(3) });
  assert.deepEqual([exchanged.loads, exchanged.saved], [1, 0]);
  // Without a checksum the code is for this process only.
  const unchecked = await run(make(SMALL.replace('1.0', '4.0')), { checksum: '\0'.repeat(16) });
  assert.deepEqual([unchecked.loads, unchecked.saved], [1, 0]);
}));

// === The version of the compiler ===

/** A copy of the compiler as installed long before `startedAt`. */
function installed(folder) {
  for (const name of readdirSync(HERE).filter(file => SOURCES.test(file))) copyFileSync(join(HERE, name), join(folder, name));
  return { directory: folder, place: placeOf(folder), startedAt: Date.now() + 2 * MARGIN_MS };
}

test('the version is that of the files, and unknown when one may have changed since the start', () => withFolder(async folder => {
  const there = installed(folder);
  const identity = readIdentity(there);
  assert.match(identity, /^[0-9a-f]{64}$/);
  assert.equal(readIdentity(there), identity);
  assert.equal(readIdentity({ ...there, startedAt: Date.now() }), null, 'changed after the start, or just before');
  assert.equal(readIdentity({ ...there, place: 'another folder' }), null, 'the folder was exchanged');
  // An old date of the last modification, as npm sets it, hides nothing.
  utimesSync(join(folder, 'wgsl-lex.js'), 1, 1);
  assert.equal(readIdentity({ ...there, startedAt: Date.now() }), null);
  assert.equal(readIdentity(there), identity);
  appendFileSync(join(folder, 'wgsl-lex.js'), ' ');
  assert.notEqual(readIdentity({ ...there, startedAt: Date.now() + 2 * MARGIN_MS }), identity);
}));

test('the version covers every file that the results depend on', () => {
  const names = readdirSync(HERE).filter(name => SOURCES.test(name));
  assert.ok(names.includes('wgsl-module.js') && names.includes('shader-store.js') && !names.some(name => name.includes('.test.')));
  for (const name of names) {
    for (const [, target] of readFileSync(join(HERE, name), 'utf8').matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)) {
      const isCovered = target.startsWith('node:') ? name.startsWith('shader-store') : names.includes(target.slice(2));
      assert.ok(isCovered, `${name} imports ${target}`);
    }
  }
});

test('a worker runs the files as they are when it starts', () => withFolder(async folder => {
  const path = join(folder, 'part.mjs'), worker = join(folder, 'worker.mjs');
  writeFileSync(worker, `import { parentPort } from 'node:worker_threads';
    import { version } from './part.mjs';
    parentPort.postMessage(version);`);
  for (const version of [1, 2]) {
    writeFileSync(path, `export const version = ${version};`);
    const running = new Worker(pathToFileURL(worker));
    const seen = await new Promise((resolve, reject) => { running.once('message', resolve).once('error', reject); });
    await running.terminate();
    assert.equal(seen, version);
  }
}));

// === The size limit ===

const KIB = 1024;
const nameOf = i => `${PREFIX}${i.toString(16).padStart(64, '0')}.bin`;
function writeEntry(folder, name, { age = 0, size = 3 * KIB, magic = 'mark' } = {}) {
  const bytes = Buffer.alloc(size);
  if (magic === 'mark') MARK.copy(bytes, MARK_OFFSET);
  else if (magic !== null) bytes.writeUInt32LE(magic.magic, magic.offset);
  const path = join(folder, name), then = Date.now() / 1000 - age;
  writeFileSync(path, bytes);
  utimesSync(path, then, then);
}
const trim = (folder, limits) => { for (const step of trimFolder(folder, limits)) assert.equal(step, undefined); };

test('above the limit the entries of both runtimes go, oldest first', () => withFolder(async folder => {
  const kinds = ['mark', C_ARTIFACT, C_HLSL_ARTIFACT];
  for (let i = 0; i < 40; i++) writeEntry(folder, nameOf(i), { age: (i + 1) * DAY_SECONDS, magic: kinds[i % 3] });
  trim(folder, { limit: 160 * KIB, target: 80 * KIB });
  assert.equal(readdirSync(folder).length, 40, 'at the limit nothing goes');
  trim(folder, { limit: 159 * KIB, target: 80 * KIB });
  assert.deepEqual(readdirSync(folder).sort(), Array.from({ length: 20 }, (_, i) => nameOf(i)));
}));

test('no file goes that is not surely an entry', () => withFolder(async folder => {
  const old = { age: 100 * DAY_SECONDS };
  const foreign = ['notes.txt', nameOf(1).replace('doe-shader-2-', ''), nameOf(1).replace('doe-shader-2-', 'other-'),
    `${nameOf(1)}.old`, `${nameOf(1)}.tmp.x.1`, `${nameOf(1)}.tmp.1.`, `${nameOf(1)}.tmp.1.2x`, nameOf(1).replace('.bin', '0.bin')];
  for (const name of foreign) writeEntry(folder, name, old);
  writeEntry(folder, nameOf(2), { ...old, magic: null }); // our name, another content
  writeFileSync(join(folder, nameOf(3)), 'short');
  mkdirSync(join(folder, nameOf(4)));
  writeEntry(folder, nameOf(5), old);
  writeEntry(folder, `${nameOf(6)}.tmp.1.2`, old); // what a process left that ended while it wrote
  writeEntry(folder, `${nameOf(7)}.tmp.1.2`, { ...old, size: 80 });
  writeFileSync(join(folder, `${nameOf(8)}.tmp.1.2`), '');
  utimesSync(join(folder, `${nameOf(8)}.tmp.1.2`), 1, 1);
  writeEntry(folder, `${nameOf(9)}.tmp.1.2`); // it is still writing
  trim(folder, { limit: 0, target: 0 });
  assert.deepEqual(readdirSync(folder).sort(), [...foreign, nameOf(2), nameOf(3), nameOf(4), `${nameOf(9)}.tmp.1.2`].sort());
}));

const C_HEADER = join(REPOSITORY, 'runtime/c/shader/src/artifact_internal.h');
testUnless(!existsSync(C_HEADER) && 'no C sources here')('the numbers of the C runtime are the ones it uses', () => {
  const header = readFileSync(C_HEADER, 'utf8');
  const number = name => Number(new RegExp(`#define ${name} (0x[0-9a-f]+)u`).exec(header)[1]);
  assert.equal(number('SHADER_ARTIFACT_MAGIC'), C_ARTIFACT.magic);
  assert.equal(number('SHADER_HLSL_ARTIFACT_MAGIC'), C_HLSL_ARTIFACT.magic);
  const cache = readFileSync(join(REPOSITORY, 'runtime/c/native/src/shader_disk_cache.h'), 'utf8');
  assert.equal(/NATIVE_SHADER_DISK_PREFIX "([^"]+)"/.exec(cache)[1], PREFIX);
});

// === Whole processes ===

const ROUNDS = 6;
function run(folder, ...options) {
  const script = join(HERE, 'tests/shader-store-process.js');
  const child = spawn(process.execPath, [script, `${ROUNDS}`, ...options], { env: { ...process.env, DOE_SHADER_CACHE_DIR: folder } });
  let out = '', problems = '';
  child.stdout.on('data', data => { out += data; });
  child.stderr.on('data', data => { problems += data; });
  return new Promise((resolve, reject) => {
    child.on('error', reject).on('close', code => {
      if (code !== 0) reject(new Error(`exit code ${code}: ${problems}`));
      else resolve({ ...JSON.parse(out || '{}'), problems });
    });
  });
}

/** Files that someone just edited keep the cache off. */
function untilUnchanged() {
  const names = readdirSync(HERE).filter(name => SOURCES.test(name));
  const changed = Math.max(...names.map(name => statSync(join(HERE, name)).ctimeMs));
  return pause(Math.max(0, changed + 1.5 * MARGIN_MS - Date.now()));
}

testUnless(skipReason())('a program that ends with process.exit() leaves whole entries for all its shaders', () => withFolder(async folder => {
  await untilUnchanged();
  for (let i = 0; i < 5; i++) {
    const cache = join(folder, `${i}`);
    assert.equal((await run(cache, 'exit')).problems, '');
    assert.equal(entriesIn(cache).length, ROUNDS);
    // Node may still open the one file it was asked to write; the clean-up finds it later.
    assert.ok(readdirSync(cache).length <= ROUNDS + 1);
  }
  const { results } = await run(join(folder, '0'));
  assert.deepEqual(results[2], [3, 6, 9, 12]);
}));

testUnless(skipReason())('processes with and without a cache do the same, also at once', () => withFolder(async folder => {
  await untilUnchanged();
  const { hasStore, ...expected } = await run('');
  assert.equal(hasStore, false);
  assert.equal(expected.messages.length, 1);
  assert.deepEqual(expected.results[2], [3, 6, 9, 12]);
  const cache = join(folder, 'cache');
  for (const { hasStore: isOn, ...found } of await Promise.all([run(cache), run(cache), run(cache)])) {
    assert.ok(isOn);
    assert.deepEqual(found, expected);
  }
  const names = readdirSync(cache).sort();
  assert.ok(names.length >= ROUNDS && names.every(name => name.endsWith('.bin')), 'whole entries and nothing else');
  const dates = names.map(name => statSync(join(cache, name)).mtimeMs);
  const { hasStore: isOn, ...found } = await run(cache);
  assert.ok(isOn);
  assert.deepEqual(found, expected);
  assert.deepEqual(readdirSync(cache).sort(), names);
  assert.deepEqual(names.map(name => statSync(join(cache, name)).mtimeMs), dates, 'nothing was written again');
}));
