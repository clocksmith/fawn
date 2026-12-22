// Camera mode with Chrome's fake camera: person in, person out, nothing leaves the device.
// node test-fawn-camera.mjs <chrome> <http page URL> <person.y4m> — the clip shows a person, then an empty room.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { PORTRAIT_POLICY, createPortrait } from '../resources/fawn-portrait.js';

// CPU contracts: stable sites, exact edges for the shader, and an empty room is no shape.
{
  const grid = 384, frame = 256, person = shift => {
    const mask = new Uint8Array(frame * frame), rgba = new Uint8ClampedArray(frame * frame * 4).fill(140);
    for (let y = 60; y < 256; y++) for (let x = 90 + shift; x < 170 + shift; x++) mask[y * frame + x] = 255;
    return [rgba, mask, [1, 0.625]];
  };
  const portrait = createPortrait(grid, frame);
  const first = portrait.update(...person(0)).targets.slice(), next = portrait.update(...person(2)).targets;
  const n = PORTRAIT_POLICY.sites;
  let kept = 0, low = Infinity, high = -Infinity;
  for (let i = 0; i < n * 4; i += 4) {
    kept += first[i] === next[i] && first[i + 1] === next[i + 1];
    low = Math.min(low, next[i + 1]); high = Math.max(high, next[i + 1]);
  }
  assert.ok(kept > n * 0.9, `a small step keeps the sites still covered (${kept}/${n})`);
  assert.equal(next[1], low);
  assert.equal(next[(n - 1) * 4 + 1], high);
  assert.equal(portrait.update(person(0)[0], new Uint8Array(frame * frame), [1, 0.625]), null);
  console.log('ok: persistent sites, shader row bounds, empty room');
}
const [executablePath, url, clip] = process.argv.slice(2);
if (!clip) throw Error('Expected a Chromium executable, a page URL and a fake-camera clip');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${clip}`] });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => message.type() === 'error' && errors.push(message.text()));
  page.on('request', request => requests.push(`${request.method()} ${new URL(request.url(), url).pathname}`));
  await page.addInitScript(() => {
    window.shapes = { live: 0, fawn: 0 };
    window.tracks = [];
    const write = GPUQueue.prototype.writeBuffer;
    GPUQueue.prototype.writeBuffer = function (buffer, offset, data, ...rest) {
      if (buffer.label === 'Cycle logo targets') shapes[data[3] ? 'live' : 'fawn']++;
      return write.call(this, buffer, offset, data, ...rest);
    };
    const open = MediaDevices.prototype.getUserMedia;
    MediaDevices.prototype.getUserMedia = async function (options) {
      window.modelBeforeConsent = performance.getEntriesByType('resource').some(entry => entry.name.endsWith('fawn-person.bin'));
      const stream = await open.call(this, options);
      tracks.push(...stream.getTracks());
      return stream;
    };
  });
  await page.goto(url);
  // A textured patch that steps right and up must read as that velocity, and stillness as none.
  const motion = await page.evaluate(async () => {
    const { createPersonModel } = await import(new URL('./fawn-person.js', location.href));
    const device = await (await navigator.gpu.requestAdapter()).requestDevice();
    const model = await createPersonModel(device, await (await fetch('./fawn-person.bin')).arrayBuffer());
    const frame = (dx, dy) => {
      const rgba = new Uint8ClampedArray(256 * 256 * 4).fill(90);
      for (let y = 90; y < 170; y++) for (let x = 90; x < 170; x++) {
        const value = 40 + ((Math.imul((x >> 2) * 73 + (y >> 2) * 151 + 7, 2654435761 | 0) >>> 24) % 200);
        rgba.fill(value, ((y - dy) * 256 + x + dx) * 4, ((y - dy) * 256 + x + dx) * 4 + 3);
      }
      return rgba;
    };
    const read = async () => {
      const copy = device.createBuffer({ size: model.motion.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(model.motion, 0, copy, 0, copy.size);
      device.queue.submit([encoder.finish()]);
      await copy.mapAsync(GPUMapMode.READ);
      const cells = new Float32Array(copy.getMappedRange()), inside = [];
      for (let y = 26; y < 38; y++) for (let x = 27; x < 39; x++) inside.push([...cells.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 3)]);
      return [0, 1, 2].map(i => inside.map(cell => cell[i]).sort((a, b) => a - b)[inside.length >> 1]);
    };
    await model.segment(frame(0, 0));
    await model.segment(frame(8, 4), 1 / 30);
    const moving = await read();
    await model.segment(frame(8, 4), 1 / 30);
    const still = await read();
    device.destroy();
    return { moving, still };
  });
  assert.deepEqual(motion.moving.slice(0, 2), [8 / 256 * 30, 4 / 256 * 30], 'direction and speed');
  assert.ok(motion.moving[2] > 0.9 && motion.still[2] === 0, 'confident when moving, silent when still');
  console.log('ok: GPU motion field direction, speed and stillness');
  requests.length = 0;
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  // The page asks as it opens, without a click.
  await page.waitForFunction(() => shapes.live > 10);
  assert.equal(await page.evaluate(() => modelBeforeConsent), false, 'the model waits for consent');
  const loaded = requests.length, fawn = await page.evaluate(() => shapes.fawn);
  const more = page.locator('#canvas-settings > summary');
  await more.click();
  await page.locator('#video').click();
  await page.waitForTimeout(1200);
  await more.click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#video').click()]);
  assert.ok((await readFile(await download.path())).length > 20000, 'the live portrait records');
  await page.waitForFunction(before => shapes.fawn > before, fawn, { timeout: 20000 });
  const back = await page.evaluate(() => shapes.live);
  await page.waitForFunction(before => shapes.live > before + 5, back, { timeout: 20000 });
  assert.ok(await page.evaluate(() => document.body.classList.contains('idle')), 'controls fade during play');
  await page.mouse.move(300, 200);
  assert.ok(!await page.evaluate(() => document.body.classList.contains('idle')), 'movement restores them');
  assert.deepEqual(requests.slice(loaded).filter(path => !path.includes('blob')), [], 'camera play makes no requests');
  await page.locator('#camera').click();
  assert.deepEqual(await page.evaluate(() => tracks.map(track => track.readyState)), ['ended']);
  assert.equal(await page.locator('#camera').getAttribute('aria-pressed'), 'false');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => tracks.length), 0, 'Stop is remembered on the next visit');
  await page.locator('#camera').click();
  await page.waitForFunction(() => shapes.live > 3);
  await page.reload();
  await page.waitForFunction(() => window.shapes?.live > 3);
  // Turning back mid-change names the direction the material is moving.
  await page.mouse.move(8, 200);
  await page.locator('[data-effect=wave]').click();
  await page.waitForFunction(() => document.querySelector('#effect').textContent === 'Flows → Magnets');
  await page.waitForTimeout(600);
  await page.locator('[data-effect=flow]').click();
  await page.waitForFunction(() => document.querySelector('#effect').textContent === 'Magnets → Flows');
  await page.waitForFunction(() => document.querySelector('#effect').textContent === 'Flows');
  // A refused camera is not remembered as wanted.
  await page.locator('#camera').click();
  await page.evaluate(() => { MediaDevices.prototype.getUserMedia = async () => { throw new DOMException('no', 'NotAllowedError'); }; });
  await page.locator('#camera').click();
  await page.waitForFunction(() => document.querySelector('#export-status').textContent === 'Camera access is blocked.');
  assert.equal(await page.evaluate(() => localStorage.getItem('fawn-camera')), 'off');
  assert.deepEqual(errors, []);
  console.log('PASS: asks on open, remembers Stop, consent before download, live portrait, recording, step away and return, camera released');
} finally {
  await browser.close();
}
