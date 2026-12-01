// Run with the packaged browser executable and its start-page resources.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const [executablePath, resources] = process.argv.slice(2);
if (!executablePath || !resources) throw new Error('Expected Fawn executable and packaged resources directory');
const profile = await mkdtemp(join(tmpdir(), 'fawn-gravity-test-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, { executablePath, headless: false,
    chromiumSandbox: true, args: ['--no-default-browser-check'] });
  await context.setOffline(true);
  const page = context.pages()[0];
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
  const controlStyle = locator => locator.evaluate(control => {
    const style = getComputedStyle(control);
    return [style.fontFamily, style.fontSize, style.minHeight, style.borderRadius, style.backgroundColor];
  });
  await page.goto(pathToFileURL(resolve(resources, 'fawn-cycle.html')).href);
  await button('Pause').click();
  await button('Resume').click();
  await button('Restart animation').click();
  const launch = page.getByRole('link', { name: 'Try Dreamvision' });
  assert.equal(await page.getByText('Try two changes from the same drawing.', { exact: false }).isVisible(), true);
  const launchStyle = await controlStyle(launch);
  assert.equal(launchStyle[2], '44px');
  await launch.click();
  await ready();
  assert.deepEqual(await controlStyle(button('Try both settings')), launchStyle);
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
  // Applying an eligible preview must reproduce all six frames AND match the preview card pixels exactly!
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
  await page.getByRole('link', { name: 'Fawn GPU demos' }).click();
  await launch.click();
  console.log('PASS: launch, cues, lock-in-review, resume-discards, apply-exact-preview-and-6-frames, reset, repeat, return');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
