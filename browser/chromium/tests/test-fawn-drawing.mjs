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
    const onSubmittedWorkDone = GPUQueue.prototype.onSubmittedWorkDone;
    const setPipeline = GPUComputePassEncoder.prototype.setPipeline;
    const beginRenderPass = GPUCommandEncoder.prototype.beginRenderPass;
    window.completionReleases = [];
    let encoded = { forces: 0, waveSteps: 0, lighting: 0, outputAttachments: 0 };
    GPUComputePassEncoder.prototype.setPipeline = function (pipeline) {
      if (pipeline.label === 'Cycle magnetic forces') encoded.forces++;
      if (pipeline.label === 'Cycle Wave solver with shared forces') encoded.waveSteps++;
      if (pipeline.label === 'Fawn magnetic height and slope') encoded.lighting++;
      return setPipeline.call(this, pipeline);
    };
    GPUCommandEncoder.prototype.beginRenderPass = function (desc) {
      if (desc.label === 'Fawn full canvas lighting') encoded.outputAttachments = desc.colorAttachments.length;
      return beginRenderPass.call(this, desc);
    };
    GPUQueue.prototype.onSubmittedWorkDone = function () {
      const done = onSubmittedWorkDone.call(this);
      if (!window.deferCompletions) return done;
      return Promise.all([done, new Promise(resolve => completionReleases.push(resolve))]);
    };
    window.simFrames = window.parcelAllocations = window.trailAllocations = window.targetWrites = 0;
    GPUDevice.prototype.createBuffer = function (desc) {
      if (desc.label === 'Cycle parcels 0') window.parcelAllocations++;
      return make.call(this, desc);
    };
    GPUQueue.prototype.submit = function (...args) {
      window.simFrames++;
      if (encoded.outputAttachments) window.lastFramePasses = encoded;
      encoded = { forces: 0, waveSteps: 0, lighting: 0, outputAttachments: 0 };
      return submit.apply(this, args);
    };
    const makeTexture = GPUDevice.prototype.createTexture;
    GPUDevice.prototype.createTexture = function (desc) {
      if (desc.label === 'Cycle particle trail 0') window.trailAllocations++;
      return makeTexture.call(this, desc);
    };
    const write = GPUQueue.prototype.writeBuffer;
    GPUQueue.prototype.writeBuffer = function (buf, offset, data, ...args) {
      if (buf.label === 'Cycle logo targets') {
        window.targetWrites++;
        const x = [], y = [];
        for (let i = 0; i < data.length; i += 4) { x.push(data[i]); y.push(data[i + 1]); }
        window.lastTargets = { minX: Math.min(...x), maxX: Math.max(...x), minY: Math.min(...y), maxY: Math.max(...y) };
      }
      return write.call(this, buf, offset, data, ...args);
    };
  });
  page.on('pageerror', error => console.error(error.message));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  // Everything but the camera and the effect switcher lives in the More panel.
  const panel = async open => {
    await page.mouse.move(8, 200);
    if (await page.locator('#canvas-settings').evaluate(details => details.open) !== open)
      await page.locator('#canvas-settings > summary').click();
  };
  const click = async id => {
    await panel(await page.locator('#canvas-settings #' + id).count() > 0);
    await page.locator('#' + id).click();
  };
  const choose = async (id, value) => { await panel(true); await page.selectOption('#' + id, value); await panel(false); };
  const motion = async () => { await click('motion'); await panel(false); };
  await choose('count-select', '4096');
  await choose('steps-select', '1');
  const before = await page.evaluate(() => ({ parcelAllocations, trailAllocations, targetWrites, simFrames }));
  assert.equal(await page.locator('#move').getAttribute('aria-pressed'), 'true');
  await click('draw');
  assert.equal(await page.locator('#draw').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('dialog:visible').count(), 0);
  assert.equal(await page.locator('#drawing-scene').inputValue(), '');

  // Ink appears under the pointer, while the running solver ignores the uncommitted stroke.
  await page.mouse.move(144, 151);
  await page.mouse.down();
  await page.mouse.move(348, 151, { steps: 8 });
  assert.ok(await page.locator('#sketch').isVisible());
  const ink = await page.locator('#sketch').evaluate(pad => {
    const bounds = pad.getBoundingClientRect();
    return pad.getContext('2d').getImageData(
      Math.round((260 - bounds.left) * pad.width / bounds.width),
      Math.round((151 - bounds.top) * pad.height / bounds.height), 1, 1).data[3];
  });
  assert.ok(ink > 200, 'guide ink stays beneath the pointer in a nonsquare viewport');
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => targetWrites), before.targetWrites);
  assert.ok(await page.evaluate(() => simFrames) > before.simFrames);
  await page.mouse.up();
  await page.waitForTimeout(180);
  await page.mouse.move(210, 174);
  await page.mouse.down();
  await page.mouse.move(330, 174, { steps: 8 });
  await page.waitForTimeout(680);
  assert.equal(await page.evaluate(() => targetWrites), before.targetWrites, 'the next stroke restarts the pause');
  await page.mouse.up();
  await page.waitForFunction(n => targetWrites > n, before.targetWrites);
  const settled = await page.evaluate(() => ({ parcelAllocations, trailAllocations, targetWrites, lastTargets }));
  assert.equal(settled.targetWrites, before.targetWrites + 1);
  assert.equal(settled.parcelAllocations, before.parcelAllocations);
  assert.equal(settled.trailAllocations, before.trailAllocations);
  assert.ok(settled.lastTargets.minX < -0.55 && settled.lastTargets.minY > 0.23,
    'GPU targets preserve the sketch location rather than fitting it to the center');
  await page.locator('#sketch').waitFor({ state: 'hidden' });

  // A pending stroke follows the user into Move. Undo removes it without a particle reset.
  await page.mouse.click(540, 340);
  await click('move');
  assert.equal(await page.locator('#move').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => targetWrites), settled.targetWrites + 1);
  assert.ok(await page.evaluate(() => lastTargets.maxX) > 0.45);
  await click('draw');
  await click('undo-sketch');
  assert.deepEqual(await page.evaluate(() => lastTargets), settled.lastTargets);
  await page.mouse.click(540, 340);
  await page.locator('#view').press('Escape');
  assert.equal(await page.locator('#move').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await page.evaluate(() => lastTargets), settled.lastTargets);
  const cycleWrites = await page.evaluate(() => targetWrites);
  for (const name of ['Flows → Magnets', 'Magnets', 'Magnets → Particles', 'Particles', 'Particles → Flows', 'Flows']) {
    await page.waitForFunction(label => {
      const failure = document.querySelector('#failure');
      if (!failure.hidden) throw Error(failure.textContent);
      return document.querySelector('#effect').textContent === label;
    }, name, { timeout: 30000 });
    assert.equal(await page.evaluate(() => targetWrites), cycleWrites, 'the scene handoff leaves the sketch in place');
    assert.equal(await page.evaluate(() => parcelAllocations), before.parcelAllocations);
    assert.equal(await page.evaluate(() => trailAllocations), before.trailAllocations);
    if (name === 'Flows → Magnets') {
      await click('draw');
      assert.equal(await page.locator('#drawing-scene').inputValue(), '');
      assert.equal(await page.locator('#effect').textContent(), name, 'entering Draw does not cut off an active blend');
      await page.mouse.move(260, 151);
      await page.mouse.down();
    } else if (name === 'Magnets') {
      assert.equal(await page.locator('#draw').getAttribute('aria-pressed'), 'true');
      await page.locator('#view').press('Escape');
      await page.mouse.up();
      await choose('steps-select', '4');
      await page.waitForFunction(() => lastFramePasses.waveSteps === 4);
      assert.deepEqual(await page.evaluate(() => lastFramePasses), {
        forces: 1, waveSteps: 4, lighting: 1, outputAttachments: 1,
      });
      await choose('steps-select', '1');
    } else if (name === 'Particles') {
      assert.equal(await page.evaluate(() => lastFramePasses.outputAttachments), 2);
    }
  }
  assert.deepEqual(await page.evaluate(() => lastTargets), settled.lastTargets);
  console.log('ok: inline ink, 600 ms debounce, Move, Undo, Escape, and all three scene handoffs');

  // Simulate slow GPU completions without changing the actual command stream.
  await page.evaluate(() => { window.deferCompletions = true; });
  await page.waitForFunction(() => completionReleases.length === 2);
  const submitted = await page.evaluate(async () => {
    const before = simFrames;
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    window.deferCompletions = false;
    completionReleases.splice(0).forEach(resolve => resolve());
    return [before, simFrames];
  });
  assert.equal(submitted[0], submitted[1], 'No third frame is submitted while two completions wait');
  await page.waitForFunction(previous => simFrames > previous, submitted[1]);
  console.log('ok: cached magnetic passes, conditional trails, and two-frame GPU bound');

  async function exported(id) {
    const [download] = await Promise.all([page.waitForEvent('download'), click(id)]);
    assert.equal(await download.failure(), null);
    return { name: download.suggestedFilename(), data: (await readFile(await download.path())).toString('base64') };
  }
  await motion();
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
  await motion();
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
  await click('clear-sketch');
  assert.equal(await page.locator('#canvas-settings').isVisible(), true);
  const beforeSettle = await page.evaluate(() => targetWrites);
  await page.mouse.click(260, 151);
  await page.waitForFunction(previous => targetWrites > previous, beforeSettle);
  assert.equal(await page.evaluate(() => targetWrites), beforeSettle + 1);
  await click('move');
  await click('restore-fawn');
  assert.equal(await page.locator('#canvas-settings').isVisible(), true);
  assert.equal((await exported('still')).name, 'fawn.png');
  assert.equal(await page.evaluate(() => parcelAllocations), before.parcelAllocations);
  await motion();
  await click('draw');
  const pausedWrites = await page.evaluate(() => targetWrites);
  await page.mouse.click(260, 151);
  await page.waitForFunction(previous => targetWrites > previous, pausedWrites);
  assert.equal(await page.locator('#status').textContent(), 'Paused');
  assert.equal(await page.locator('#sketch').evaluate(pad => pad.classList.contains('settled')), false);
  await motion();
  assert.equal(await page.locator('#sketch').getAttribute('class'), 'settled');
  await choose('drawing-scene', 'wave');
  await click('move');
  await click('draw');
  assert.equal(await page.locator('#drawing-scene').inputValue(), 'wave');
  console.log('PASS: inline drawing, stable targets and allocations through a full cycle, paused PNG and moving video');
} finally {
  await browser.close();
}
