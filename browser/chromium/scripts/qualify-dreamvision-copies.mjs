#!/usr/bin/env node
// Matched standard-WebGPU control for Dreamvision checkpoint strategies.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';

const [, , output, pairCount = '5'] = process.argv;
const pairs = Number(pairCount);
assert.ok(output && Number.isSafeInteger(pairs) && pairs > 0,
  'Usage: qualify-dreamvision-copies.mjs OUTPUT.json [PAIRS]');

const ROOT = new URL('../resources/', import.meta.url);
const MIMES = {
  css: 'text/css',
  html: 'text/html',
  js: 'text/javascript',
  svg: 'image/svg+xml',
  txt: 'text/plain',
};
const demo = JSON.parse(await readFile(new URL('dreamvision/package-assets.json', ROOT), 'utf8'));
const files = ['fawn-ui.css', 'fawn-icon.svg', ...demo.map(file => 'dreamvision/' + file)];
const assets = new Map(await Promise.all(files.map(async file => [
  '/' + file, await readFile(new URL(file, ROOT)),
])));
const hashes = Object.fromEntries([...assets].map(([file, bytes]) => [
  file, createHash('sha256').update(bytes).digest('hex'),
]));

const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const body = assets.get(url.pathname);
  if (!body) return response.writeHead(404).end();
  const extension = url.pathname.split('.').at(-1);
  response.writeHead(200, {
    'Content-Type': MIMES[extension],
    'Cache-Control': 'no-store',
  }).end(body);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

let browser;
try {
  browser = await chromium.launch({
    channel: 'chrome',
    headless: false,
    chromiumSandbox: true,
    ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
  });
  const cdp = await browser.newBrowserCDPSession();
  const gpu = (await cdp.send('SystemInfo.getInfo')).gpu;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/dreamvision/index.html`);
  await page.locator('#status').filter({ hasText: 'Ready.' }).waitFor();

  const sample = policy => page.evaluate(async copyPolicy => {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU is required.');
    const device = await adapter.requestDevice();
    const state = createDreamvisionWebGpuState(device, { policy: copyPolicy });
    const surfaceSetupMs = [];
    const trial = {
      ...GravityTrial,
      surface(...args) {
        const started = performance.now();
        const surface = GravityTrial.surface(...args);
        surfaceSetupMs.push(performance.now() - started);
        return surface;
      },
    };
    const comparisons = [];
    const score = {
      ...GravityScore,
      async run(...args) {
        const result = await GravityScore.run(...args);
        comparisons.push(result.samples);
        return result;
      },
    };
    const runner = createDreamvisionRunner({ device, trial, score, state });
    const digest = async image => Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', image.data)),
      byte => byte.toString(16).padStart(2, '0'),
    ).join('');
    const difference = (before, after) => ({
      commands: after.commands - before.commands,
      bytes: after.bytes - before.bytes,
    });
    try {
      const setupStarted = performance.now();
      const originalFrame = await runner.reset();
      const seedAndReadMs = performance.now() - setupStarted;
      const original = await digest(originalFrame);
      const firstStarted = performance.now();
      await runner.compare();
      const firstCompareMs = performance.now() - firstStarted;
      await runner.cancel();
      comparisons.length = 0;
      const setupCount = surfaceSetupMs.length;
      const before = state.stats();
      const started = performance.now();
      const reviewed = await runner.compare();
      const compareMs = performance.now() - started;
      const afterCompare = state.stats();
      const frames = await Promise.all(reviewed.map(preview => digest(preview.image)));
      if (frames.length !== 2 || frames[0] === frames[1]) throw Error('Previews must differ.');
      if (comparisons.length !== 2 || comparisons.some(candidate => candidate.length !== 6)) {
        throw Error('Each comparison must contain six sampled frames.');
      }
      const allFrames = await Promise.all(comparisons.map(candidate => Promise.all(candidate.map(digest))));
      const choice = reviewed.findIndex(preview => preview.passed);
      if (choice < 0) throw Error('No candidate reached the acceptance gate.');
      const applyStarted = performance.now();
      const applied = await runner.apply(choice);
      const applyMs = performance.now() - applyStarted;
      const appliedHash = await digest(applied);
      if (appliedHash !== frames[choice] || appliedHash === original) throw Error('Apply changed the result.');
      if (surfaceSetupMs.length !== setupCount) throw Error('Warm trial allocated a new renderer.');
      return {
        policy: copyPolicy,
        original,
        frames,
        allFrames,
        appliedHash,
        compareMs,
        applyMs,
        surfaceSetupMs,
        seedAndReadMs,
        firstCompareMs,
        compareCopy: difference(before, afterCompare),
        applyCopy: difference(afterCompare, state.stats()),
      };
    } finally {
      await runner.close();
      device.destroy();
    }
  }, policy);

  function assertEquivalent(full, selective) {
    assert.equal(full.original, selective.original);
    assert.deepEqual(full.allFrames, selective.allFrames);
    assert.equal(full.appliedHash, selective.appliedHash);
    assert.ok(selective.compareCopy.bytes < full.compareCopy.bytes);
  }

  const warm = [await sample('full'), await sample('selective')];
  assertEquivalent(...warm);
  const measured = [];
  for (let index = 0; index < pairs; index++) {
    const order = index % 2 === 0 ? ['full', 'selective'] : ['selective', 'full'];
    const first = await sample(order[0]);
    const second = await sample(order[1]);
    const [full, selective] = order[0] === 'full' ? [first, second] : [second, first];
    assertEquivalent(full, selective);
    measured.push({ order, full, selective });
  }
  assert.deepEqual(errors, []);
  await writeFile(output, JSON.stringify({
    browser: browser.version(),
    gpu: gpu.devices[0],
    assets: hashes,
    cache: {
      profile: 'One fresh sandboxed Chrome profile, alternating order across pairs',
      perTrial: 'Fresh GPU device; seed and compare once before timing warm preview',
      driverCache: 'Uninstrumented',
    },
    timers: {
      surfaceSetupMs: 'Host renderer, resource and pipeline creation per surface',
      seedAndReadMs: 'Original surface setup, seeded work, and readback',
      firstCompareMs: 'First comparison including candidate setup, scoring and readback',
      compareMs: 'Warm seeded original to both scored previews, including readback',
      applyMs: 'Start Apply through six-frame validation and commit',
    },
    warm,
    pairs: measured,
  }, null, 2) + '\n');
  console.log(`${pairs} matched copy pairs passed. Receipt: ${output}`);
} finally {
  await browser?.close();
  server.close();
}
