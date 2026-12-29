// Unit tests for cross-platform real-model runner helpers and Windows process sampler.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  createWin32Sampler,
  memorySamplerMetadata,
  parseSharedUploadMetrics,
  parseWin32CommitLine,
  parseWin32MemoryLine,
  parseWin32TreeLine,
  requirePositiveMiB,
  resolvePlaywrightImportSpec,
  validateConfig,
  win32CommitMiB,
  win32ProcessMiB,
  win32TreeMiB,
} from './run-real-model.mjs';

test('memorySamplerMetadata returns honest platform sampler and measure strings', () => {
  const mac = memorySamplerMetadata('darwin');
  assert.equal(mac.memorySampler, 'macos_footprint');
  assert.match(mac.measure, /footprint/i);

  const win = memorySamplerMetadata('win32');
  assert.equal(win.memorySampler, 'windows_private_and_gpu_counters');
  assert.match(win.measure, /PrivateMemorySize64/);
  assert.match(win.measure, /CommitTotal/);

  assert.throws(() => memorySamplerMetadata('linux'), /unsupported platform: linux/);
});

test('resolvePlaywrightImportSpec converts existing file paths to file:// URLs and preserves bare specifiers', () => {
  assert.equal(resolvePlaywrightImportSpec('playwright', () => false), 'playwright');
  const existingPath = path.resolve('playwright-core', 'index.mjs');
  assert.equal(resolvePlaywrightImportSpec(existingPath, () => true), pathToFileURL(existingPath).href);
});

test('parseWin32MemoryLine parses OK lines and rejects DEAD or malformed lines', () => {
  assert.deepEqual(parseWin32MemoryLine('OK 214.5 310.25 14200.5 32768.0'), {
    mib: 214.5,
    workingSetMiB: 310.25,
    sysCommitMiB: 14200.5,
    sysCommitLimitMiB: 32768.0,
  });
  assert.equal(parseWin32MemoryLine('DEAD'), null);
  assert.equal(parseWin32MemoryLine('OK 10 20'), null);
  assert.equal(parseWin32MemoryLine('OK -1 20 30 40'), null);
  for (const line of ['OK 0 20 30 40', 'OK 10 0 30 40', 'OK 10 20 0 40', 'OK 10 20 30 0', 'OK 10 20 -1 -1']) {
    assert.equal(parseWin32MemoryLine(line), null, line);
  }
  assert.equal(parseWin32MemoryLine('OK NaN 20 30 40'), null);
  assert.equal(parseWin32MemoryLine(''), null);
});

test('parseWin32TreeLine parses TREE lines and rejects malformed lines', () => {
  assert.deepEqual(parseWin32TreeLine('TREE 842.75 7'), { mib: 842.75, processCount: 7 });
  for (const line of ['TREE 0 0', 'TREE 0 1', 'TREE 10 0', 'DEAD']) assert.equal(parseWin32TreeLine(line), null, line);
  assert.equal(parseWin32TreeLine('TREE -5 1'), null);
  assert.equal(parseWin32TreeLine('TREE 10 1.5'), null);
  assert.equal(parseWin32TreeLine('BAD 10 1'), null);
});

test('parseWin32CommitLine requires a positive commit total and limit', () => {
  assert.equal(parseWin32CommitLine('SYS 14200.5 32768'), 14200.5);
  for (const line of ['SYS -1 -1', 'SYS 0 32768', 'SYS 14200.5 0', 'SYS 14200.5', 'SYS', 'DEAD', '']) {
    assert.equal(parseWin32CommitLine(line), null, line);
  }
});

test('Windows measurements throw instead of returning a missing or zero reading', async () => {
  for (const value of [null, undefined, 0, -1, NaN, Infinity, '5']) {
    assert.throws(() => requirePositiveMiB(value, 'reading'), /reading: expected a positive MiB reading/);
  }
  const sampler = (reading, commit) => ({ tree: async () => reading, sample: async () => reading, sysCommitMiB: async () => commit });
  for (const bad of [null, { mib: 0, processCount: 0 }, { mib: 0.2, processCount: 1 }]) {
    await assert.rejects(win32TreeMiB(sampler(bad), 42), /process tree of browser 42/);
    await assert.rejects(win32ProcessMiB(sampler(bad), 42), /process 42/);
  }
  for (const bad of [null, 0, -1]) await assert.rejects(win32CommitMiB(sampler(null, bad)), /system commit/);
  const good = sampler({ mib: 10.6, processCount: 2 }, 14200.5);
  assert.deepEqual([await win32TreeMiB(good, 42), await win32ProcessMiB(good, 42), await win32CommitMiB(good)], [11, 11, 14200.5]);
});

// A stand-in child runs on every platform, so the pipe handling is not only tested on Windows.
const IDLE = 'setInterval(() => {}, 1000)';
function samplerWithIdleChild(t) {
  let child;
  const sampler = createWin32Sampler({
    spawnProcess: (_command, _args, options) => (child = spawn(process.execPath, ['-e', IDLE], options)),
  });
  t.after(() => child.kill('SIGKILL')); // A failed assertion must not leave the child holding the test run open.
  return { sampler, child };
}

test('stdin and stdout stream errors reject every pending request and leave Node running', async (t) => {
  for (const name of ['stdin', 'stdout']) {
    const { sampler, child } = samplerWithIdleChild(t);
    const exited = once(child, 'exit');
    const expected = new RegExp(`win32 sampler ${name}: write EPIPE`);
    const pending = [sampler.sysCommitMiB(), sampler.sample(1), sampler.tree(1)]
      .map((request) => assert.rejects(request, expected));
    await once(child, 'spawn');
    child[name].destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    await Promise.all(pending);
    await assert.rejects(sampler.sysCommitMiB(), /win32 sampler/);
    sampler.close();
    sampler.close();
    await exited;
  }
});

test('a sampler killed before its exit is noticed rejects requests and closes cleanly', async (t) => {
  const { sampler, child } = samplerWithIdleChild(t);
  await once(child, 'spawn');
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  // Block the event loop so the write below reaches a dead child before Node reports the exit.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  await Promise.all([sampler.sysCommitMiB(), sampler.tree(1)].map((request) => assert.rejects(request, /win32 sampler/)));
  sampler.close();
  await exited;
});

test('live Windows sampler reports no reading for an exited process, even with a live orphan',
  { skip: process.platform !== 'win32' },
  async () => {
    // The parent leaves one detached child running, prints its PID and exits.
    const parent = spawn(process.execPath, ['-e', `
      const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
      child.unref();
      console.log(child.pid);`], { stdio: ['ignore', 'pipe', 'inherit'] });
    let printed = '';
    parent.stdout.on('data', (chunk) => { printed += chunk; });
    await once(parent, 'close');
    const orphan = Number(printed);
    const sampler = createWin32Sampler();
    try {
      assert.ok((await sampler.sample(orphan)).mib > 0);
      assert.equal(await sampler.sample(parent.pid), null);
      assert.equal(await sampler.tree(parent.pid), null);
      await assert.rejects(win32TreeMiB(sampler, parent.pid), /expected a positive MiB reading, received null/);
    } finally {
      sampler.close();
      process.kill(orphan);
    }
  });

test('parseSharedUploadMetrics tallies uploads, private copies, refusals, ABI mismatches, and diagnostics', () => {
  const stderr = [
    'doe_shared_upload: 42 hashes listed',
    'doe_shared_upload: first size=1048576',
    'doe_shared_upload: first size=2097152',
    'doe_shared_upload: joined size=1048576',
    'doe_shared_upload: joined size=2097152',
    'doe_shared_buffer_private_copy: path=write_buffer size=65536',
    'doe_shared_buffer_write_refused: path=copy_dst size=131072',
    'GPUValidationError: sealed buffer',
    'out of memory in allocator',
    'runtime_abi_mismatch: expected 1',
  ].join('\r\n');
  const metrics = parseSharedUploadMetrics(stderr, 'a'.repeat(64));
  assert.equal(metrics.runtimeAbiMismatchLogged, true);
  assert.deepEqual(metrics.sharedUploads, {
    listSha256: 'a'.repeat(64),
    joinedBytes: 3145728,
    listed: 42,
    first: 2,
    joined: 2,
    joinedMiB: 3,
    listUnreadable: false,
  });
  assert.deepEqual(metrics.sharedWritesPrivateCopy, { 'path=write_buffer size=65536': 1 });
  assert.deepEqual(metrics.sharedWritesRefused, { 'path=copy_dst size=131072': 1 });
  assert.equal(metrics.memoryErrorLines.length, 1);
  assert.equal(metrics.gpuErrorLines.length, 1);
});

test('validateConfig enforces arm names, FAWN_UPLOAD_LIST, SINGLE_SITE rules, and FAWN_DOE_LIB', () => {
  assert.throws(() => validateConfig({ ARMS: 'bogus-arm' }), /unknown arm: bogus-arm/);
  assert.throws(
    () => validateConfig({ ARMS: 'doe-upload-sharing', FAWN_DOE_LIB: '/lib/doe' }),
    /doe-upload-sharing requires FAWN_UPLOAD_LIST/,
  );
  assert.throws(
    () => validateConfig({ ARMS: 'dawn', SINGLE_SITE: 'A', CONCURRENT_PROMPT: 'hi' }),
    /SINGLE_SITE=A or B requires ARMS=stock-chrome and CONCURRENT_PROMPT/,
  );
  assert.throws(
    () => validateConfig({ ARMS: 'stock-chrome', SINGLE_SITE: 'A' }),
    /SINGLE_SITE=A or B requires ARMS=stock-chrome and CONCURRENT_PROMPT/,
  );
  assert.throws(
    () => validateConfig({ ARMS: 'doe-sharing-off' }),
    /set FAWN_DOE_LIB for Doe arms/,
  );

  const valid = validateConfig({
    ARMS: 'dawn,doe-upload-sharing',
    FAWN_DOE_LIB: '/lib/webgpu_doe_c.dll',
    FAWN_UPLOAD_LIST: '/tmp/model.sha256',
    SITE_A_TEMPERATURE: '0',
    FIRST: 'B',
  });
  assert.deepEqual(valid.arms, ['dawn', 'doe-upload-sharing']);
  assert.equal(valid.usesDoe, true);
  assert.equal(valid.temperature, 0);
  assert.equal(valid.first, 'B');
});

test('live Windows sampler queries GPU, MEM, TREE, SYS against current process and rejects after close',
  { skip: process.platform !== 'win32' },
  async () => {
    const sampler = createWin32Sampler();
    try {
      const gpu = await sampler.gpuProcess(process.pid);
      assert.equal(gpu, null);

      const mem = await sampler.sample(process.pid);
      assert.ok(mem && mem.mib > 0 && mem.workingSetMiB > 0 && mem.sysCommitMiB > 0 && mem.sysCommitLimitMiB >= mem.sysCommitMiB);

      const tree = await sampler.tree(process.pid);
      assert.ok(tree && tree.mib >= mem.mib && tree.processCount >= 1);

      const sysCommit = await sampler.sysCommitMiB();
      assert.ok(typeof sysCommit === 'number' && sysCommit > 0);
    } finally {
      sampler.close();
    }
    await assert.rejects(() => sampler.sample(process.pid), /win32 sampler/);
    await assert.rejects(() => sampler.tree(process.pid), /win32 sampler/);
  });
