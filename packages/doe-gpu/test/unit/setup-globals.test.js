#!/usr/bin/env node
// setupGlobals() on a host that has a WebGPU of its own: a chosen runtime
// replaces it, an app that chose nothing keeps it and is told, and a host that
// refuses is an error that changes nothing.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const SURFACE = new URL('../../src/runtime-surface.js', import.meta.url).href;
const INSTALLER = new URL('../../src/vendor/webgpu/shared/public-surface.js', import.meta.url).href;

// The choice is final for a process, so each case has its own. The provider is
// a stand-in for the C one: only the globals are under test here.
function run(source, runtime = '') {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createRuntimeSurface } from ${JSON.stringify(SURFACE)};
    import { setupGlobalsOnTarget } from ${JSON.stringify(INSTALLER)};
    class DoeDevice {} class HostDevice {}
    const hostGpu = { name: 'host' };
    const doe = createRuntimeSurface({
      create: () => ({ name: 'doe' }),
      setupGlobals: (target, _args, options) => setupGlobalsOnTarget(target, { name: 'doe' }, { GPUDevice: DoeDevice, GPUMapMode: {} }, options),
      providerInfo: () => ({}),
    });
    const host = () => ({ navigator: { gpu: hostGpu }, GPUDevice: HostDevice });
    const seen = target => [target.navigator.gpu.name, target.GPUDevice.name];
    process.stdout.write(JSON.stringify((${source})({ doe, host, seen })));`],
  { encoding: 'utf8', env: { ...process.env, DOE_WEBGPU_RUNTIME: runtime } });
  assert.equal(child.status, 0, child.stderr);
  return { result: JSON.parse(child.stdout), messages: child.stderr.trim().split('\n').filter(Boolean) };
}
const setUp = args => `({ doe, host, seen }) => { const target = host(); doe.setupGlobals(target, ${args}); return seen(target); }`;
const HOST = ['host', 'HostDevice'];
const DOE = ['doe', 'DoeDevice'];

const unchosen = run(`({ doe, host, seen }) => { const target = host(); doe.setupGlobals(target); doe.setupGlobals(host()); return seen(target); }`);
assert.deepEqual(unchosen.result, HOST, 'an app that chose nothing keeps the WebGPU of its host');
assert.equal(unchosen.messages.length, 1, 'and is told once');
assert.match(unchosen.messages[0], /navigator\.gpu stays this host's own WebGPU, not Doe's.*DOE_WEBGPU_RUNTIME.*globals: 'replace'/);

for (const [args, runtime] of [["{ runtime: 'c' }", ''], ['null', 'c'], ['[]', 'c'], ["{ globals: 'replace' }", '']]) {
  assert.deepEqual(run(setUp(args), runtime), { result: DOE, messages: [] }, `replaced with ${args}, DOE_WEBGPU_RUNTIME="${runtime}"`);
}
const kept = run(setUp("{ runtime: 'c', globals: 'install-missing' }"));
assert.deepEqual([kept.result, kept.messages.length], [HOST, 1], 'an app can keep the host with a chosen runtime, and is told');

const earlier = run("({ doe, host, seen }) => { doe.create({ runtime: 'c' }); const target = host(); doe.setupGlobals(target); return seen(target); }");
assert.deepEqual(earlier.result, DOE, 'a runtime chosen by an earlier create() counts');

const refusals = run(`({ doe, host, seen }) => [() => { const target = host(); Object.freeze(target.navigator); return target; },
  () => Object.defineProperty(host(), 'GPUDevice', { configurable: false })].map(make => {
    const target = make();
    try { doe.setupGlobals(target, { runtime: 'c' }); return 'accepted'; } catch (error) { return [error.code, ...seen(target), target.GPUMapMode ?? null]; }
  })`);
assert.deepEqual(refusals.result, [['DOE_GLOBAL_CONFLICT', ...HOST, null], ['DOE_GLOBAL_CONFLICT', ...HOST, null]],
  'a host that does not allow it is an error, and nothing is half replaced');

const unknown = run(`({ doe, host }) => { try { doe.setupGlobals(host(), { globals: 'force' }); } catch (error) { return [error.code, error.message]; } }`);
assert.equal(unknown.result[0], 'DOE_RUNTIME_OPTION');
assert.match(unknown.result[1], /"install-missing" or "replace"; got "force"/);

const owners = run(`({ doe }) => {
  const owner = () => doe.providerInfo().navigatorGpu;
  const define = value => Object.defineProperty(globalThis, 'navigator', { value, configurable: true });
  define({}); const none = owner();
  define({ gpu: { name: 'host' } }); const host = owner();
  define({ gpu: doe.create() }); const assigned = owner();
  define({}); const first = doe.setupGlobals(); const installed = owner();
  doe.setupGlobals(globalThis, { runtime: 'c' });
  return [none, host, assigned, installed, navigator.gpu === first];
}`);
assert.deepEqual(owners.result, [null, 'host', 'doe', 'doe', true], 'providerInfo() says whose navigator.gpu it is; ours is not replaced again');
console.log('ok: setupGlobals() replaces the WebGPU of a host only for an app that chose, and says when it does not');
