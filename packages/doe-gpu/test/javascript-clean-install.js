#!/usr/bin/env node
// The JavaScript runtime from packed packages: both are installed offline into
// an empty project, the installed command builds the binding, and an app written
// for the C runtime runs on JavaScript because of one environment variable.
//
//   node test/javascript-clean-install.js [--host node|bun|deno]
//
// Needs a C++ compiler and a GPU, or DOE_JS_ADAPTER_TYPE=software.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmInvocation } from './lib/npm-invocation.js';

const PACKAGES = ['../', '../../../runtime/js/'].map(path => fileURLToPath(new URL(path, import.meta.url)));
const ENGINE = 'node_modules/@clocksmith/doe-gpu-js-core';
const HOST_ARGUMENTS = Object.freeze({ node: [], bun: [], deno: ['run', '--allow-all'] });
// Computes through the `doe-gpu/js` entry, which needs no choice of runtime.
const DIRECT_APP = fileURLToPath(new URL('../../../runtime/js/tests/installed-compute.mjs', import.meta.url));
const COMMAND_TIMEOUT_MS = 180_000;
// Nothing of the checkout may help: no library path, and no C library to fall back to.
const REMOVED_VARIABLES = /^DOE_(?:JS_\w+_ABI|LIB|WEBGPU_RUNTIME)$/;

// It names no runtime, so this text runs unchanged on either one.
const APP = `
import { providerInfo, setupGlobals } from 'doe-gpu';
setupGlobals();
const adapter = await navigator.gpu.requestAdapter();
const device = await adapter.requestDevice();
const module = device.createShaderModule({ code: [
  '@group(0) @binding(0) var<storage, read_write> d: array<u32>;',
  '@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {',
  '  d[g.x] = d[g.x] * 2u + 1u;',
  '}',
].join('\\n') });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
const count = 256;
const { COPY_DST, COPY_SRC, MAP_READ, STORAGE } = GPUBufferUsage;
const data = device.createBuffer({ size: count * 4, usage: STORAGE | COPY_SRC | COPY_DST });
const readback = device.createBuffer({ size: count * 4, usage: MAP_READ | COPY_DST });
device.queue.writeBuffer(data, 0, Uint32Array.from({ length: count }, (_, index) => index));
const encoder = device.createCommandEncoder();
const pass = encoder.beginComputePass();
pass.setPipeline(pipeline);
pass.setBindGroup(0, device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: data } }],
}));
pass.dispatchWorkgroups(count / 64);
pass.end();
encoder.copyBufferToBuffer(data, 0, readback, 0, count * 4);
device.queue.submit([encoder.finish()]);
await readback.mapAsync(GPUMapMode.READ);
const words = new Uint32Array(readback.getMappedRange());
const { runtime, navigatorGpu, javascriptEngine, doeLibraryPath } = providerInfo();
console.log(JSON.stringify({ exact: words.every((word, index) => word === index * 2 + 1), adapter: adapter.info.description,
  runtime, navigatorGpu, engine: javascriptEngine?.source, library: doeLibraryPath }));
device.destroy();
`;

function parseHosts(argv) {
  const host = argv[0] === '--host' ? argv[1] : undefined;
  if (argv.length > 0 && !Object.hasOwn(HOST_ARGUMENTS, host)) {
    throw new Error('Usage: javascript-clean-install.js [--host node|bun|deno]');
  }
  return host ? [host] : ['node'];
}

const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !REMOVED_VARIABLES.test(name)),
);
Object.assign(environment, { DOE_WEBGPU_LIB: '/no-c-library-in-this-test', NO_COLOR: '1' });

function run(command, args, cwd, extra = {}) {
  const env = { ...environment, ...extra };
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: COMMAND_TIMEOUT_MS });
  if (result.error) throw result.error;
  return result;
}

function runChecked(...args) {
  const result = run(...args);
  assert.equal(result.status, 0, `${args[0]} ${args[1].join(' ')}\n${result.stdout}${result.stderr}`);
  return result.stdout;
}

const hosts = parseHosts(process.argv.slice(2));
const { executable: node, prefixArgs: npm } = npmInvocation();
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'doe-js-install-')));
try {
  const tarballs = join(scratch, 'tarballs');
  const app = join(scratch, 'app');
  for (const directory of [tarballs, app]) mkdirSync(directory);
  for (const directory of PACKAGES) {
    runChecked(node, [...npm, 'pack', '--ignore-scripts', '--pack-destination', tarballs, '-q'], directory);
  }
  const manifest = { name: 'javascript-install-check', version: '1.0.0', type: 'module', private: true };
  writeFileSync(join(app, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(app, 'app.js'), APP);
  copyFileSync(DIRECT_APP, join(app, 'direct.mjs'));
  const install = names => runChecked(node, [...npm, 'install', '--offline', '--omit=optional', '--no-audit', '--no-fund', '-q',
    ...names.map(name => join(tarballs, name))], app);
  const start = (host, file, extra) =>
    run(host === 'node' ? node : host, [...HOST_ARGUMENTS[host], file], app, extra);
  const startApp = host => start(host, 'app.js', { DOE_WEBGPU_RUNTIME: 'js' });
  const [wrapper, engine] = ['doe-gpu-0', 'clocksmith-']
    .map(prefix => readdirSync(tarballs).find(name => name.startsWith(prefix)));

  install([wrapper]);
  assert.match(startApp('node').stderr,
    /cannot start: @clocksmith\/doe-gpu-js-core is not installed\. .*RUNTIMES\.md says how to install it from source/);
  console.log('ok: without the engine package, the error says where to read how to install it');

  install([wrapper, engine]);
  assert.match(startApp('node').stderr,
    /cannot start: .*is not built for these sources\. Build it with: node .*build-host-library\.js/);
  console.log('ok: without the binding, the error says how to build it');

  runChecked(node, [...npm, 'exec', '--offline', '--', 'doe-js-build'], app);
  for (const host of hosts) {
    const result = startApp(host);
    assert.equal(result.status, 0, `${host}\n${result.stdout}${result.stderr}`);
    const report = JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert.deepEqual([report.exact, report.runtime, report.navigatorGpu], [true, 'js', 'doe']);
    assert.equal(report.engine, '@clocksmith/doe-gpu-js-core', 'the engine is the installed package');
    assert.ok(report.library.startsWith(join(app, ENGINE)), `the binding is the installed one: ${report.library}`);
    console.log(`ok: an installed app computes on JavaScript under ${host}, on ${report.adapter}`);

    const direct = start(host, 'direct.mjs');
    assert.equal(direct.status, 0, `${host}\n${direct.stdout}${direct.stderr}`);
    console.log(`ok: the doe-gpu/js entry computes under ${host}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
