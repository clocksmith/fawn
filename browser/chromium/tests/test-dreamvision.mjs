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
  await page.goto(pathToFileURL(resolve(resources, 'fawn-cycle.html')).href);
  await button('Pause').click();
  await button('Resume').click();
  await button('Restart animation').click();
  await page.getByRole('link', { name: 'Try Dreamvision' }).click();
  await ready();
  const start = await read();
  const previews = await run();
  assert.equal(await read(), start);
  await button('Resume original').click();
  assert.equal(await read(), start);
  assert.deepEqual(await run(), previews);
  await page.locator('#choices button:enabled').first().click();
  await page.locator('#status').filter({ hasText: 'All six frames' }).waitFor();
  assert.notEqual(await read(), start);
  await button('Reset demo').click();
  await ready();
  assert.equal(await read(), start);
  await page.locator('#original').click({ position: { x: 80, y: 50 } });
  await page.waitForFunction(before => document.querySelector('#original').toDataURL() !== before, start);
  const drawn = await read();
  assert.notDeepEqual(await run(), previews);
  assert.equal(await read(), drawn);
  await page.getByRole('link', { name: 'Fawn GPU demos' }).click();
  await page.getByRole('link', { name: 'Try Dreamvision' }).waitFor();
  console.log('PASS: launch, pause, restart, draw, compare, preserve, apply six frames, reset, repeat, return');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
