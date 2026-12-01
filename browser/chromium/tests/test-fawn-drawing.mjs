// Exercise the packaged file URL or a hosted development URL with a real WebGPU browser.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const [executablePath, url] = process.argv.slice(2);
if (!url || !executablePath) throw Error('Expected a Chromium executable and a start-page URL');
const args = process.env.FAWN_TEST_SOFTWARE_GPU === '1'
  ? ['--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'] : [];
const browser = await chromium.launch({ executablePath, args, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 540 } });
  await page.addInitScript(() => {
    const make = GPUDevice.prototype.createBuffer;
    const submit = GPUQueue.prototype.submit;
    window.simFrames = window.parcelAllocations = window.targetWrites = 0;
    GPUDevice.prototype.createBuffer = function (desc) {
      if (desc.label === 'Cycle parcels 0') window.parcelAllocations++;
      return make.call(this, desc);
    };
    GPUQueue.prototype.submit = function (...args) {
      window.simFrames++;
      return submit.apply(this, args);
    };
    const write = GPUQueue.prototype.writeBuffer;
    GPUQueue.prototype.writeBuffer = function (buf, offset, data, ...args) {
      if (buf.label === 'Cycle logo targets') {
        window.targetWrites++;
        // The test stroke runs top left to bottom right. World Y points up.
        const axis = [];
        for (let i = 0; i < data.length; i += 4) axis.push(data[i] + data[i + 1]);
        window.strokeWidth = Math.max(...axis) - Math.min(...axis);
      }
      return write.call(this, buf, offset, data, ...args);
    };
  });
  page.on('pageerror', error => console.error(error.message));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  const click = id => page.locator('#' + id).click();
  await page.locator('summary').click();
  await page.selectOption('#count-select', '4096');
  await page.selectOption('#steps-select', '1');
  await page.locator('summary').click();
  const before = await page.evaluate(() => [parcelAllocations, targetWrites]);
  await click('draw');
  assert.ok(await page.locator('#animate-sketch').isDisabled());
  const pad = await page.locator('#sketch').boundingBox();
  await page.mouse.move(pad.x + pad.width * 0.2, pad.y + pad.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(pad.x + pad.width * 0.8, pad.y + pad.height * 0.8, { steps: 8 });
  await page.mouse.up();
  await click('animate-sketch');
  assert.equal(await page.evaluate(() => parcelAllocations), before[0]);
  assert.ok(await page.evaluate(() => targetWrites) > before[1]);
  assert.ok(await page.evaluate(() => strokeWidth < 0.12), 'active guides follow the drawn diagonal');
  await click('draw');
  const original = await page.locator('#sketch').evaluate(c => c.toDataURL());
  await click('clear-sketch');
  await click('cancel-sketch');
  await click('draw');
  assert.equal(await page.locator('#sketch').evaluate(c => c.toDataURL()), original);
  await click('cancel-sketch');

  async function exported(id) {
    const [download] = await Promise.all([page.waitForEvent('download'), click(id)]);
    assert.equal(await download.failure(), null);
    return { name: download.suggestedFilename(), data: (await readFile(await download.path())).toString('base64') };
  }
  await page.selectOption('#drawing-scene', 'wave');
  await page.waitForFunction(() => {
    const failure = document.querySelector('#failure');
    if (!failure.hidden) throw Error(failure.textContent);
    return document.querySelector('#effect').textContent === 'Magnets';
  }, null, { timeout: 90000 });
  console.log('ok: drawing applied, editing cancelled, Magnets reached');
  await click('motion');
  const png = await exported('still');
  assert.equal(png.name, 'fawn-drawing.png');
  const visible = await page.evaluate(async data => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const pixels = new Uint32Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
    return [image.width, image.height, new Set(pixels).size];
  }, png.data);
  assert.deepEqual(visible.slice(0, 2), [720, 540]);
  assert.ok(visible[2] > 32, 'PNG should contain visible artwork');
  await click('motion');
  await click('video');
  const start = await page.evaluate(() => simFrames);
  await page.waitForFunction(n => simFrames > n + 20, start);
  const clip = await exported('video');
  assert.match(clip.name, /^fawn-animation\.(mp4|webm)$/);
  const movie = await page.evaluate(async ({ name, data }) => {
    const player = document.createElement('video');
    player.muted = true;
    player.src = 'data:video/' + name.split('.').pop() + ';base64,' + data;
    document.body.append(player);
    const ready = new Promise((resolve, reject) => {
      player.onloadeddata = resolve;
      player.onerror = () => reject(Error('Exported video could not be decoded'));
    });
    await ready;
    const c = document.createElement('canvas');
    c.width = 96; c.height = 72;
    const ctx = c.getContext('2d');
    function pixels() {
      ctx.drawImage(player, 0, 0, 96, 72);
      return c.toDataURL();
    }
    const first = pixels();
    const ended = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Exported clip did not finish playing')), 10000);
      player.onended = () => { clearTimeout(timer); resolve(); };
    });
    await player.play();
    await ended;
    const changed = first !== pixels();
    player.remove();
    return [player.videoWidth, player.videoHeight, changed];
  }, clip);
  assert.deepEqual(movie, [720, 540, true]);
  await click('draw');
  await click('restore-fawn');
  assert.equal(await page.locator('#still').isVisible(), false);
  assert.equal(await page.evaluate(() => parcelAllocations), before[0]);
  console.log('PASS: draw, apply, cancel, restore, unchanged particle allocation, paused PNG and moving video');
} finally {
  await browser.close();
}
