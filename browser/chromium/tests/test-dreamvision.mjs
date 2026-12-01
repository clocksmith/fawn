// Run with the packaged browser executable and its start-page resources.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const [executablePath, resources, ...options] = process.argv.slice(2);
const nativeCheckpoint = options.includes('--native-checkpoint');
const standaloneOnly = options.includes('--standalone-only');
if (!executablePath || !resources) throw new Error('Expected Fawn executable and packaged resources directory');
const profile = await mkdtemp(join(tmpdir(), 'fawn-gravity-test-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, { executablePath, headless: false,
    chromiumSandbox: true, args: ['--no-default-browser-check', ...(nativeCheckpoint ? [
      '--use-webgpu-runtime=doe', '--enable-blink-features=FawnCommandBatch',
    ] : [])] });
  await context.setOffline(true);
  const page = context.pages()[0];
  if (nativeCheckpoint) {
    await page.addInitScript(() => {
      const submit = globalThis.GPUQueue?.prototype.fawnTextureCheckpoint;
      globalThis.checkpointOperations = [];
      if (typeof submit !== 'function') return;
      GPUQueue.prototype.fawnTextureCheckpoint = async function (operation, token, textures) {
        const result = await submit.call(this, operation, token, textures);
        checkpointOperations.push({ operation, token, textureCount: textures.length });
        return result;
      };
    });
  }
  page.setDefaultTimeout(20_000);
  const button = name => page.getByRole('button', { name, exact: true });
  const read = () => page.locator('#original').evaluate(canvas => canvas.toDataURL());
  const ready = () => page.locator('#status').filter({ hasText: 'Ready.' }).waitFor();
  const run = async () => {
    await button('Try both settings').click();
    await page.locator('#choices:not([hidden])').waitFor();
    const images = await page.locator('#choices canvas').evaluateAll(canvases => canvases.map(c => c.toDataURL()));
    assert.equal(images.length, 2);
    assert.notEqual(images[0], images[1]);
    return images;
  };
  await page.goto(pathToFileURL(resolve(resources, 'dreamvision/index.html')).href);
  await ready();
  assert.equal(await button('Try both settings').evaluate(control =>
    getComputedStyle(control).minHeight), '44px');
  // Verify pre-prediction gravity direction cues and adapter disclosure are visible before comparing.
  const introText = await page.locator('main').innerText();
  assert.match(introText, /Gravity −25 \(pulls hot dye down\)/);
  assert.match(introText, /Gravity \+25 \(lifts hot dye up\)/);
  assert.match(introText, /simulation-specific adapter/i);
  const start = await read();
  const previews = await run();
  assert.equal(await read(), start);
  // Original must visually indicate held/locked state and ignore pointer clicks during review.
  assert.equal(await page.locator('#original').getAttribute('aria-disabled'), 'true');
  assert.equal(await page.locator('#original').evaluate(el => getComputedStyle(el).cursor), 'not-allowed');
  assert.match(await page.locator('#original-caption').innerText(), /held/i);
  await page.locator('#original').click({ position: { x: 40, y: 30 } });
  assert.equal(await read(), start);
  // Resume original discards previews and unlocks original drawing.
  await button('Resume original').click();
  await page.locator('#choices[hidden]').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#original').getAttribute('aria-disabled'), 'false');
  assert.equal(await page.locator('#original').evaluate(el => getComputedStyle(el).cursor), 'crosshair');
  assert.equal(await read(), start);
  assert.deepEqual(await run(), previews);
  // Force a mismatch in the candidate's checked frame. Both the displayed
  // original and the authoritative GPU fields must survive the failed Apply.
  await page.evaluate(() => {
    const run = GravityScore.run;
    GravityScore.run = async (...args) => {
      GravityScore.run = run;
      const result = await run(...args);
      result.samples.at(-1).data[0] ^= 1;
      return result;
    };
  });
  await page.locator('#choices figure button:enabled').first().click();
  await page.locator('#status').filter({ hasText: 'Apply differed from the preview' }).waitFor();
  assert.equal(await read(), start);
  await button('Resume original').click();
  assert.deepEqual(await run(), previews);
  // Applying a preview must reproduce all six frames and match the preview card exactly.
  const applyCard = page.locator('#choices figure').filter({ has: page.locator('button:enabled') }).first();
  const selectedPreview = await applyCard.locator('canvas').evaluate(c => c.toDataURL());
  await applyCard.locator('button:enabled').click();
  await page.locator('#status').filter({ hasText: 'all six frames' }).waitFor();
  const applied = await read();
  assert.notEqual(applied, start);
  assert.equal(applied, selectedPreview);
  await button('Reset demo').click();
  await ready();
  assert.equal(await read(), start);
  await page.locator('#original').click({ position: { x: 80, y: 50 } });
  await page.waitForFunction(before => document.querySelector('#original').toDataURL() !== before, start);
  const drawn = await read();
  assert.notDeepEqual(await run(), previews);
  assert.equal(await read(), drawn);
  if (nativeCheckpoint) {
    const operations = await page.evaluate(() => globalThis.checkpointOperations);
    for (const operation of [1, 2, 3]) {
      assert(operations.some(entry => entry.operation === operation
        && entry.textureCount === (operation === 3 ? 0 : 8)),
      `Expected native checkpoint operation ${operation} in the browser.`);
    }
  }
  if (!standaloneOnly) {
    await page.getByRole('link', { name: 'Fawn GPU demos' }).click();
    const scene = page.locator('#drawing-scene');
    await page.waitForFunction(() => !document.getElementById('drawing-scene').disabled);
    const settings = page.locator('#canvas-settings > summary');
    await settings.click();
    const provenance = page.locator('#fawn-build-info');
    await provenance.waitFor();
    assert.match(await provenance.textContent(), /Page source [0-9a-f]{12}/);
    assert.equal(await provenance.getByRole('link', { name: 'Asset hashes' }).getAttribute('href'),
      './fawn-build.json');
    await settings.click();
    if (await scene.locator('option[value="dreamvision"]').count()) {
      await button('Pause').click();
      const center = await page.evaluate(() => ({
        x: Math.floor(innerWidth / 4), y: Math.floor(innerHeight / 4),
        width: Math.floor(innerWidth / 2), height: Math.floor(innerHeight / 2),
      }));
      const priorCycle = await page.screenshot({ clip: center });
      const cycleUrl = page.url();
      await scene.selectOption('dreamvision');
      await page.locator('#dream-status').filter({ hasText: 'Ready.' }).waitFor();
      assert.equal(page.url(), cycleUrl);
      // Three strokes near the top leave both gravity previews below the scoring target.
      const dreamCanvas = page.locator('#dream-canvas');
      const box = await dreamCanvas.boundingBox();
      for (const heightFraction of [0.08, 0.10, 0.12]) {
        const y = box.y + box.height * heightFraction;
        await page.mouse.move(box.x + box.width * 0.15, y);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.85, y, { steps: 23 });
        await page.mouse.up();
      }
      await button('Try gravity').click();
      const integratedChoices = page.locator('#dream-choices:not([hidden])');
      await integratedChoices.waitFor();
      const missedTarget = integratedChoices.locator('figure').filter({ hasText: 'Target missed' });
      assert.equal(await missedTarget.count(), 2);
      assert.equal(await missedTarget.locator('button:enabled').count(), 2);
      const integratedCard = missedTarget.first();
      const integratedPreview = await integratedCard.locator('canvas')
        .evaluate(canvas => canvas.toDataURL());
      await integratedCard.locator('button:enabled').click();
      await page.locator('#dream-status').filter({ hasText: 'all six frames' }).waitFor();
      assert.equal(await page.locator('#dream-canvas').evaluate(canvas => canvas.toDataURL()),
        integratedPreview);
      await scene.selectOption('');
      await button('Resume').waitFor();
      assert.deepEqual(await page.screenshot({ clip: center }), priorCycle);
      assert.equal(page.url(), cycleUrl);
    } else {
      await page.getByRole('link', { name: 'Try Dreamvision' }).click();
      await ready();
    }
  }
  console.log('PASS: offline Dreamvision, forced Apply mismatch recovery, and verified Apply');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
