import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { binaryIdentity, browserIdentities, launch, verifyStockProtocol } from './real-model-launch.mjs';

const runner = fileURLToPath(new URL('run-real-model.mjs', import.meta.url));
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fawn-launch-test-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}

test('rejects a Fawn environment-clearing wrapper before launch', (t) => {
  const file = path.join(fixture(t), 'Chromium');
  fs.writeFileSync(file, '#!/bin/sh\nunset DOE_SHARED_UPLOAD_LIST\n', {mode: 0o755});
  assert.throws(() => browserIdentities(['doe-upload-sharing'], {FAWN_BINARY: file}), /FAWN_REAL_BINARY/);
});

test('drains complete stderr before reporting a failed launch and exit code', async () => {
  const message = '1'.repeat(100000) + '\nallocation fixture tail\n';
  const signaled = launch(process.execPath, ['-e', 'process.stderr.write("1".repeat(100000) + "\\nallocation fixture tail\\n"); process.exitCode = 37'], process.env);
  await assert.rejects(signaled.endpoint, /exited before endpoint \(37\)/);
  assert.deepEqual(await signaled.close(), {code: 37, signal: null});
  assert.equal(signaled.stderr(), message);
});

test('endpoint discovery handles spawn failure, timeout and a split URL', async () => {
  const failed = launch('/does/not/exist/browser', [], process.env);
  await assert.rejects(failed.endpoint, /ENOENT/);
  await failed.close();
  const hung = launch(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], process.env, 30);
  await assert.rejects(hung.endpoint, /did not report/);
  assert.equal((await hung.close()).signal, 'SIGTERM');
  const ready = launch(process.execPath, ['-e', 'process.stderr.write("old line\\nDevTools listening on ws://127."); setTimeout(() => process.stderr.write("0.0.1:1234/devtools/browser/id\\n"), 30); setInterval(() => {}, 10000)'], process.env);
  assert.equal(await ready.endpoint, 'ws://127.0.0.1:1234/devtools/browser/id');
  await ready.close();
});

test('rejects Fawn commands in stock protocol without invoking them', async (t) => {
  const commands = [{name: 'getVersion'}];
  const server = http.createServer((req, res) => {
    assert.equal(req.url, '/json/protocol');
    res.end(JSON.stringify({domains: [{domain: 'Browser', commands}]}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = `ws://127.0.0.1:${server.address().port}/devtools/browser/id`;
  await verifyStockProtocol(endpoint);
  commands.push({name: 'fawnShareIdenticalBuffers'});
  await assert.rejects(verifyStockProtocol(endpoint), /Fawn-specific/);
});

test('a stock-only CLI launch emits a classified receipt with native stderr and signal', {skip: process.platform !== 'darwin'}, (t) => {
  const dir = fixture(t);
  const binary = path.join(dir, 'Stock Chromium.app', 'Contents', 'MacOS', 'Chromium');
  fs.mkdirSync(path.dirname(binary), {recursive: true});
  const c = path.join(dir, 'browser.c');
  fs.writeFileSync(c, '#include <stdio.h>\n#include <signal.h>\nint main(void) { fputs("fixture startup diagnostic\\n", stderr); raise(SIGTERM); }\n');
  execFileSync('cc', [c, '-o', binary]);
  const playwright = path.join(dir, 'fixture.mjs');
  fs.writeFileSync(playwright, 'export const chromium = {};');
  const digest = crypto.createHash('sha256').update(fs.readFileSync(binary)).digest('hex');
  const env = {PATH: process.env.PATH, HOME: dir, CHROME_BINARY: binary, STOCK_CHROMIUM_SHA256: digest, PLAYWRIGHT: playwright,
    SCRATCH: dir, ARMS: 'stock-chrome', SINGLE_SITE: 'B', CONCURRENT_PROMPT: 'fixed task'};
  assert.throws(() => browserIdentities(['stock-chrome'], {...env, STOCK_CHROMIUM_SHA256: 'abc'}), /SHA256/);
  assert.throws(() => browserIdentities(['stock-chrome', 'dawn'], {...env, FAWN_REAL_BINARY: binary}), /separate/);
  const receipt = path.join(dir, 'receipt.json');
  const run = spawnSync(process.execPath, [runner, receipt], {env, encoding: 'utf8'});
  assert.equal(run.status, 1, run.stderr);
  const result = JSON.parse(fs.readFileSync(receipt));
  assert.equal(result.singleSite, 'B');
  assert.deepEqual(Object.keys(result.sites), ['B']);
  assert.equal(result.fawnBuild, undefined);
  const [arm] = result.arms;
  assert.equal(arm.errorStage, 'browser launch');
  assert.equal(arm.launchStderr, 'fixture startup diagnostic\n');
  assert.deepEqual(arm.processExit, {code: null, signal: 'SIGTERM'});
  assert.equal(arm.repliesCompleted, false);
  assert.equal(arm.executable.sha256, digest);
});

test('single-site CLI uses the selected origin and retains the matching raw reply', {skip: process.platform !== 'darwin'}, async (t) => {
  const dir = fixture(t);
  const binary = path.join(dir, 'Stock Chromium.app', 'Contents', 'MacOS', 'Chromium');
  fs.mkdirSync(path.dirname(binary), {recursive: true});
  const server = http.createServer((req, res) => res.end(JSON.stringify({domains: [{domain: 'Browser', commands: [{name: 'getVersion'}]}]})));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const source = path.join(dir, 'browser.c');
  fs.writeFileSync(source, `#include <stdio.h>\n#include <unistd.h>\nint main(void) { fputs("DevTools listening on ws://127.0.0.1:${server.address().port}/devtools/browser/fixture\\n", stderr); for (;;) pause(); }\n`);
  execFileSync('cc', [source, '-o', binary]);
  const playwright = path.join(dir, 'fixture.mjs');
  fs.writeFileSync(playwright, `
    import assert from 'node:assert/strict';
    const prompts = [], fixed = process.env.CONCURRENT_PROMPT;
    let input;
    const box = {async fill(value) { input = value; }, async inputValue() { return input; }};
    const output = {locator: () => ({count: () => 0}), textContent: () => 'You: ' + input + '\\n\\nAssistant: { "example": 8 }'};
    const page = {
      goto(url) { assert.equal(url, 'https://ebenezerdon.github.io/simple-webllm-chat/'); },
      selectOption() {}, on() {}, waitForFunction() {},
      click(selector) { if (selector === 'button[type="submit"]') prompts.push(input); },
      locator(selector) { return selector === '#prompt' ? box : output; }
    };
    let opened = 0;
    export const chromium = {connectOverCDP: async () => ({
      contexts: () => [{newPage() {assert.equal(++opened, 1); return page;}}],
      version: () => '158.0.fixture', newBrowserCDPSession: () => ({}),
      close: async () => { assert.deepEqual(prompts, ['Say hi in three words.', fixed]); }
    })};
  `);
  fs.writeFileSync(path.join(dir, 'ps'), '#!/bin/sh\nexit 0\n', {mode: 0o755});
  fs.writeFileSync(path.join(dir, 'footprint'), '#!/bin/sh\necho "Footprint: 0 B"\n', {mode: 0o755});
  const receipt = path.join(dir, 'result.json');
  const env = {PATH: dir + ':' + process.env.PATH, HOME: dir, CHROME_BINARY: binary, PLAYWRIGHT: playwright,
    STOCK_CHROMIUM_SHA256: crypto.createHash('sha256').update(fs.readFileSync(binary)).digest('hex'),
    SCRATCH: dir, ARMS: 'stock-chrome', SINGLE_SITE: 'B', CONCURRENT_PROMPT: 'exact fixed prompt'};
  await promisify(execFile)(process.execPath, [runner, receipt], {env});
  const [arm] = JSON.parse(fs.readFileSync(receipt)).arms;
  assert.equal(arm.repliesCompleted, true);
  assert.deepEqual(arm.singleSite, {site: 'B', prompt: env.CONCURRENT_PROMPT, assistantReply: '{ "example": 8 }'});
  assert.deepEqual(Object.keys(arm.outputs), ['B1']);
  assert.equal(arm.outputs.B1, 'You: Say hi in three words.\n\nAssistant: { "example": 8 }');
  assert.equal(arm.concurrent, undefined);
  assert.equal(arm.sharedUploads.joinedBytes, 0);
});

function makeMinimalPe() {
  const buf = Buffer.alloc(128, 0);
  buf[0] = 0x4d; buf[1] = 0x5a; // MZ
  buf.writeUInt32LE(0x40, 0x3c); // e_lfanew = 64
  buf[0x40] = 0x50; buf[0x41] = 0x45; buf[0x42] = 0x00; buf[0x43] = 0x00; // PE\0\0
  return buf;
}

test('win32 rejects .bat/.cmd/shell wrappers and malformed .exe files before launch', (t) => {
  const dir = fixture(t);
  const bat = path.join(dir, 'chrome.bat');
  const cmd = path.join(dir, 'chrome.cmd');
  const sh = path.join(dir, 'chrome.sh');
  const fakeExe = path.join(dir, 'chrome.exe');
  fs.writeFileSync(bat, '@echo off\r\nset DOE_SHARED_UPLOAD_LIST=\r\n');
  fs.writeFileSync(cmd, '@echo off\r\n');
  fs.writeFileSync(sh, '#!/bin/sh\n');
  fs.writeFileSync(fakeExe, 'MZ' + 'not-a-pe'.repeat(16));
  for (const wrapper of [bat, cmd, sh, fakeExe]) {
    assert.throws(() => browserIdentities(['doe-upload-sharing'], {FAWN_BINARY: wrapper}, 'win32'), /FAWN_REAL_BINARY/);
  }
});

test('win32 verifies PE executable identity, STOCK_CHROMIUM_SHA256, and separate-binary policy', (t) => {
  const dir = fixture(t);
  const fawnDir = path.join(dir, 'fawn');
  const stockDir = path.join(dir, 'stock');
  fs.mkdirSync(fawnDir);
  fs.mkdirSync(stockDir);
  const fawnExe = path.join(fawnDir, 'chrome.exe');
  const stockExe = path.join(stockDir, 'chrome.exe');
  const wrongNameExe = path.join(stockDir, 'custom.exe');
  const pe = makeMinimalPe();
  const stockPe = Buffer.concat([pe, Buffer.from('stock-build')]);
  fs.writeFileSync(fawnExe, pe);
  fs.writeFileSync(stockExe, stockPe);
  fs.writeFileSync(wrongNameExe, stockPe);
  const stockSha = crypto.createHash('sha256').update(stockPe).digest('hex');
  const fawnSha = crypto.createHash('sha256').update(pe).digest('hex');

  const ids = browserIdentities(['doe-upload-sharing', 'stock-chrome'], {
    FAWN_REAL_BINARY: fawnExe, CHROME_BINARY: stockExe, STOCK_CHROMIUM_SHA256: stockSha,
  }, 'win32');
  assert.equal(ids.fawn.sha256, fawnSha);
  assert.equal(ids.stock.sha256, stockSha);

  assert.throws(() => browserIdentities(['stock-chrome'], {
    CHROME_BINARY: stockExe, STOCK_CHROMIUM_SHA256: 'deadbeef',
  }, 'win32'), /STOCK_CHROMIUM_SHA256/);
  assert.throws(() => browserIdentities(['doe-upload-sharing', 'stock-chrome'], {
    FAWN_REAL_BINARY: stockExe, CHROME_BINARY: stockExe, STOCK_CHROMIUM_SHA256: stockSha,
  }, 'win32'), /separate/);
  assert.throws(() => browserIdentities(['stock-chrome'], {
    CHROME_BINARY: wrongNameExe, STOCK_CHROMIUM_SHA256: stockSha,
  }, 'win32'), /separate/);

  const marker = path.join(stockDir, 'chrome.fawn-doe-wrapped');
  fs.writeFileSync(marker, '1');
  assert.throws(() => browserIdentities(['stock-chrome'], {
    CHROME_BINARY: stockExe, STOCK_CHROMIUM_SHA256: stockSha,
  }, 'win32'), /separate/);
});

test('win32 accepts a real Windows PE executable natively on Windows', {skip: process.platform !== 'win32'}, (t) => {
  const dir = fixture(t);
  const stockExe = path.join(dir, 'chrome.exe');
  fs.copyFileSync(process.execPath, stockExe);
  const expectedSha = crypto.createHash('sha256').update(fs.readFileSync(stockExe)).digest('hex');
  const id = binaryIdentity(stockExe);
  assert.equal(id.sha256, expectedSha);
  const ids = browserIdentities(['stock-chrome'], {CHROME_BINARY: stockExe, STOCK_CHROMIUM_SHA256: expectedSha});
  assert.equal(ids.stock.sha256, expectedSha);
});
