#!/usr/bin/env node
// The WebGPU runtime is chosen once: the create() option, then
// DOE_WEBGPU_RUNTIME, then C. An unknown name, a runtime that cannot start and
// a second, different choice are errors; none of them starts the other runtime.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MISSING = '/missing';
const entry = name => fileURLToPath(new URL(`../../src/${name}.js`, import.meta.url));

// Neither runtime can start here: the C library and the JS library are missing
// on purpose, so an error names the runtime that was really tried.
function run(source, environment = {}, name = 'index') {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import * as doe from ${JSON.stringify(entry(name))};
     const attempt = action => { try { action(); return 'started'; } catch (error) { return [error.code ?? error.providerFailureReason, error.message]; } };
     process.stdout.write(JSON.stringify(await (${source})(doe, attempt)));`], {
    encoding: 'utf8',
    env: { ...process.env, DOE_WEBGPU_RUNTIME: '', DOE_WEBGPU_LIB: `${MISSING}/libwebgpu_doe_c.so`,
      DOE_JS_BACKEND: 'vulkan', DOE_JS_VULKAN_ABI: `${MISSING}/vulkan.so`, DOE_JS_VULKAN_NODE_ABI: `${MISSING}/vulkan.node`,
      ...environment },
  });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}
const C_FAILED = 'runtime_library_unavailable';
const JS_FAILED = 'DOE_RUNTIME_UNAVAILABLE';
const js = { DOE_WEBGPU_RUNTIME: 'js' };

// Bun's own entry needs Bun; test-integration-webgpu-runtime-bun.js covers it.
for (const name of ['index', 'native', 'compute', 'deno']) {
  const create = '(doe, attempt) => attempt(() => doe.create())';
  const setup = '(doe, attempt) => attempt(() => doe.setupGlobals({}))';
  assert.equal(run(create, {}, name)[0], C_FAILED, `${name}: C is the default`);
  for (const action of [create, setup]) {
    const [code, message] = run(action, js, name);
    assert.equal(code, JS_FAILED, `${name}: a JavaScript runtime that cannot start is an error`);
    assert.match(message, /JavaScript runtime cannot start: .*\/missing\/vulkan/);
  }
  const [code, message] = run(create, { DOE_WEBGPU_RUNTIME: 'zig' }, name);
  assert.equal(code, 'DOE_RUNTIME_UNKNOWN');
  assert.match(message, /DOE_WEBGPU_RUNTIME must be "c" or "js"; got "zig"/);
}

const attempts = run(`(doe, attempt) => [
  attempt(() => doe.create({ runtime: 'js' })), attempt(() => doe.setupGlobals({}, { runtime: 'js' })),
  attempt(() => doe.create({ runtime: 'rust' })), attempt(() => doe.create(['runtime-flag'])),
  attempt(() => doe.create({ backend: 'vulkan' })), attempt(() => doe.create({ runtime: 'js', backend: 'opengl' }))]`);
assert.deepEqual(attempts.map(([code]) => code),
  [JS_FAILED, JS_FAILED, 'DOE_RUNTIME_UNKNOWN', C_FAILED, 'DOE_RUNTIME_OPTION', JS_FAILED]);
assert.equal(run(`(doe, attempt) => attempt(() => doe.create({ runtime: 'c' }))`, js)[0], C_FAILED,
  'the option wins over the environment');

const infos = [{}, js].map(environment => run('doe => doe.providerInfo()', environment));
assert.deepEqual(infos.map(info => [info.runtime, info.runtimeSelectionReason, info.libraryFlavor, info.loaded]),
  [['c', 'default', 'missing', false], ['js', 'environment', 'doe-js', false]]);
assert.match(infos[1].loadError, /JavaScript runtime cannot start/);

const nativeOnly = run(`(doe, attempt) => [doe.nativeFastPathInfo(), doe.packagePipelineCacheFlush(),
  attempt(() => doe.createNativeDirect()), attempt(() => doe.createDoeRuntime())]`, js);
assert.deepEqual([nativeOnly[0], nativeOnly[1], nativeOnly[2][0], nativeOnly[3][0]],
  [null, false, 'DOE_RUNTIME_UNSUPPORTED', 'DOE_RUNTIME_UNSUPPORTED']);

// The choice becomes final when a runtime starts, not before.
const { startWebgpuRuntime, webgpuRuntime } = await import('../../src/webgpu-runtime.js');
delete process.env.DOE_WEBGPU_RUNTIME;
assert.throws(() => startWebgpuRuntime({ runtime: 'js' }, () => { throw new Error('no driver'); }), /no driver/);
assert.deepEqual(webgpuRuntime(), { runtime: 'c', reason: 'default' });
assert.equal(startWebgpuRuntime({ runtime: 'js' }, runtime => `gpu on ${runtime}`), 'gpu on js');
assert.equal(startWebgpuRuntime(null, runtime => runtime), 'js', 'a later create() without an option joins the running runtime');
assert.throws(() => startWebgpuRuntime({ runtime: 'c' }, () => assert.fail('must not start')),
  error => error.code === 'DOE_RUNTIME_ALREADY_SELECTED');
assert.deepEqual(webgpuRuntime(), { runtime: 'js', reason: 'explicit-option' });
console.log('ok: the WebGPU runtime is chosen once, by option, environment or default, without fallback');
