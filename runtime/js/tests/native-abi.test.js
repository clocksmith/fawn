// Compile and execute unchanged and extended C11 WebGPU consumers against
// runtime/js/native-abi.c + Node JS host without calling Doe C or Dawn.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import nodeTest from 'node:test';
import { fileURLToPath } from 'node:url';
import { DRIVER_ERROR, DriverError } from '../driver-contract.js';
import { createGPUObject } from '../gpu-adapter.js';
import { serveNativeAbiSocket } from '../native-abi-bridge.js';
import { createGPU, resolveHost } from '../provider.js';
import { skipReason } from './frontend-fixture.js';
import { testUnless } from './test-unless.js';
import { withOwnAdapter } from './open-device.js';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');
const FAILING_BUFFER_SIZE = 4096; // as in native-abi-errors.c

const cc = process.env.CC || 'cc';

function compileConsumerAddon(stage, consumerSource) {
  const nodeHeaders = process.env.NODE_HEADERS
    || resolve(dirname(process.execPath), '../include/node');
  const flags = ['-std=c11', '-O2', '-fPIC', '-Wall', '-Wextra', '-Werror', '-D_POSIX_C_SOURCE=200809L'];
  const linker = process.platform === 'darwin'
    ? ['-bundle', '-undefined', 'dynamic_lookup']
    : ['-shared'];

  const consumerObj = join(stage, 'consumer.o');
  const abiSources = ['native-abi', 'native-resources-abi'];
  const hostObj = join(stage, 'host.o');
  const addonPath = join(stage, 'native_abi_consumer.node');

  execFileSync(cc, [
    ...flags,
    '-I', join(REPO_ROOT, 'runtime/vendor/webgpu-headers'),
    '-I', join(REPO_ROOT, 'runtime/c/native/tests'),
    '-Dmain=doe_consumer_main',
    '-c', consumerSource,
    '-o', consumerObj,
  ], { stdio: 'inherit' });
  for (const name of abiSources) {
    execFileSync(cc, [
      ...flags,
      '-I', join(REPO_ROOT, 'runtime/vendor/webgpu-headers'),
      '-c', join(REPO_ROOT, 'runtime/js', name + '.c'),
      '-o', join(stage, name + '.o'),
    ], { stdio: 'inherit' });
  }
  execFileSync(cc, [
    ...flags,
    '-I', nodeHeaders,
    '-c', join(REPO_ROOT, 'runtime/js/tests/native-abi-host.c'),
    '-o', hostObj,
  ], { stdio: 'inherit' });
  execFileSync(cc, [
    ...linker,
    ...abiSources.map(name => join(stage, name + '.o')),
    consumerObj,
    hostObj,
    '-o', addonPath,
  ], { stdio: 'inherit' });

  return addonPath;
}

async function runConsumerAddon(addonPath, createGpu) {
  const addon = require(addonPath);
  const negative = addon.probeMissingHost();
  assert.equal(negative.failedClosed, true);
  assert.equal(negative.reason, 'missing_js_host_socket');

  const { fd, done } = addon.start();
  const socket = new Socket({ fd, readable: true, writable: true });
  try {
    const summary = await serveNativeAbiSocket(socket, { createGpu });
    const exitCode = await done;
    assert.equal(exitCode, 0);
    assert.equal(summary.objectsRemaining, 0);
    assert.equal(summary.futuresRemaining, 0);
    return summary;
  } finally {
    socket.destroy();
  }
}

/** Compile one C program against the bridge and run it on `createGpu`. Returns the bridge's counts. */
async function runConsumer(source, gpu = createGPU()) {
  const stage = mkdtempSync(join(tmpdir(), 'doe-native-abi-'));
  try {
    const { stats } = await runConsumerAddon(compileConsumerAddon(stage, join(REPO_ROOT, source)), () => withOwnAdapter(gpu));
    return stats;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// A machine may have no compiler. One that CC names must be there.
const hasNoCompiler = !process.env.CC && spawnSync(cc, ['--version'], { stdio: 'ignore' }).error?.code === 'ENOENT';
const missing = skipReason() || (hasNoCompiler && 'no C compiler');
const test = testUnless(missing);
// The C programs require a software adapter unless told otherwise.
if (!missing && resolveHost().adapterType === 'hardware') process.env.DOE_C_TEST_ADAPTER = 'physical';

nodeTest('the package holds every file that its native sources include', () => {
  const folder = join(REPO_ROOT, 'runtime/js');
  const listing = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: folder, encoding: 'utf8', shell: process.platform === 'win32' });
  const packed = new Set(JSON.parse(listing)[0].files.map(file => file.path));
  const sources = [...packed].filter(path => /\.(c|h|m|cpp)$/.test(path));
  assert.ok(sources.includes('native-abi.c'));
  assert.ok(sources.includes('native-resources-abi.c'));
  for (const path of sources) {
    for (const [, name] of readFileSync(join(folder, path), 'utf8').matchAll(/^#include "([^"]+)"/gm)) {
      if (name !== 'webgpu.h') assert.ok(packed.has(name), `${path} includes ${name}, which is not packed`);
    }
  }
});

test('an unchanged C readback program runs on the JavaScript host, and fails closed without one', async () => {
  const stats = await runConsumer('runtime/c/native/tests/readback_placement.c');
  assert.equal(stats.submitted, 1);
  assert.equal(stats.mappedRanges, 4);
});

test('an unchanged C write order program runs on the JavaScript host', async () => {
  const stats = await runConsumer('runtime/c/native/tests/write_order.c');
  assert.ok(stats.submitted >= 15);
});

test('a C program computes, clears, labels, waits and catches errors', async () => {
  const stats = await runConsumer('runtime/js/tests/native-abi-consumer.c');
  assert.equal(stats.submitted, 2);
  assert.equal(stats.mappedRanges, 6);
});

// The device is real. Its driver fails twice on purpose, because no request is sure to exhaust a machine's memory.
test('validation, out-of-memory and internal errors reach C as their own type', async () => {
  const fail = (code, message) => { throw new DriverError(code, message); };
  await runConsumer('runtime/js/tests/native-abi-errors.c', createGPUObject(async () => {
    const { module, libraryPath, adapterType } = resolveHost();
    const adapter = await (await import(`../${module}`)).openAdapter({ abiPath: libraryPath, adapterType });
    return { ...adapter, openDevice(request) {
      const driver = adapter.openDevice(request);
      const createBuffer = driver.createBuffer.bind(driver);
      driver.createBuffer = descriptor => (descriptor.size === FAILING_BUFFER_SIZE
        ? fail(DRIVER_ERROR.OUT_OF_MEMORY, 'no memory, for this test') : createBuffer(descriptor));
      driver.createComputePipeline = () => fail(DRIVER_ERROR.INTERNAL, 'no pipeline, for this test');
      return driver;
    } };
  }, new Set()));
});
