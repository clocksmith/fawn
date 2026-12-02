#!/usr/bin/env node
/**
 * End-to-end physical-GPU verification of Slide 13 in Stock Chrome:
 *   Phone request -> Reploid peer returns 2 settings -> Desktop DreamVision previews both
 *   without changing the original drawing -> Discard leaves original bit-identical ->
 *   Second phone request -> Apply updates original to match the approved preview.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startDreamvisionPeerServer } from '../scripts/dreamvision-peer-demo.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');
const OUT_DIR = resolve(REPO_ROOT, 'artifacts/slide13-demo');
const require = createRequire(import.meta.url);
const { chromium } = require(join(REPO_ROOT, 'browser/chromium/node_modules/playwright-core'));

async function canvasHash(page, selector) {
  return page.evaluate(async (sel) => {
    const canvas = document.querySelector(sel);
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }, selector);
}

mkdirSync(OUT_DIR, { recursive: true });
const bridge = await startDreamvisionPeerServer({ host: '127.0.0.1', port: 0 });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu'],
});

try {
  const desktopContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const desktop = await desktopContext.newPage();
  const phone = await phoneContext.newPage();
  desktop.on('pageerror', err => { throw err; });
  phone.on('pageerror', err => { throw err; });

  await desktop.goto(`${bridge.baseUrl}/dreamvision/index.html`, { waitUntil: 'domcontentloaded' });
  await desktop.waitForFunction(() => document.querySelector('main')?.dataset.phase === 'edit', { timeout: 15000 });

  // Draw a quick stroke on desktop canvas so we have a custom original drawing.
  const box = await desktop.locator('#original').boundingBox();
  await desktop.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.5);
  await desktop.mouse.down();
  await desktop.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.45, { steps: 6 });
  await desktop.mouse.up();
  await desktop.waitForTimeout(250);

  const originalHashBefore = await canvasHash(desktop, '#original');

  // 1. Phone sends first request -> Reploid peer returns [+14, -38] -> Desktop previews both.
  await phone.goto(`${bridge.baseUrl}/dreamvision/phone.html`, { waitUntil: 'domcontentloaded' });
  await phone.fill('#prompt', 'Try a gentle upward lift against a strong downward pull');
  await phone.click('#send');

  await desktop.waitForFunction(() => document.querySelector('main')?.dataset.phase === 'review', { timeout: 20000 });
  const cardCaptions1 = await desktop.locator('#choices figcaption').allTextContents();
  assert.equal(cardCaptions1.length, 2, 'Desktop must show 2 preview cards');
  assert.match(cardCaptions1[0], /\+14/, 'First preview must reflect peer gravity +14');
  assert.match(cardCaptions1[1], /38/, 'Second preview must reflect peer gravity -38');

  // Original drawing must be bit-identical while previews are shown.
  const originalHashDuringReview = await canvasHash(desktop, '#original');
  assert.equal(originalHashDuringReview, originalHashBefore, 'Original drawing must remain untouched during preview');

  await desktop.screenshot({ path: join(OUT_DIR, 'desktop-review-proposal1.png') });
  await phone.screenshot({ path: join(OUT_DIR, 'phone-proposal1.png') });

  // Discard on desktop -> original stays bit-identical & phone receives discarded confirmation.
  await desktop.click('#resume');
  await desktop.waitForFunction(() => document.querySelector('main')?.dataset.phase === 'edit', { timeout: 10000 });
  const originalHashAfterDiscard = await canvasHash(desktop, '#original');
  assert.equal(originalHashAfterDiscard, originalHashBefore, 'Original drawing must remain bit-identical after Discard');
  await phone.waitForFunction(() => document.getElementById('decision-badge')?.dataset.state === 'discarded', { timeout: 10000 });

  // 2. Phone sends second request -> Reploid peer returns [-12, +36] -> Desktop previews & Approves card 1.
  await phone.fill('#prompt', 'Compare soft downward drift with strong upward buoyancy');
  await phone.click('#send');
  await desktop.waitForFunction(() => document.querySelector('main')?.dataset.phase === 'review', { timeout: 20000 });
  const cardCaptions2 = await desktop.locator('#choices figcaption').allTextContents();
  assert.match(cardCaptions2[0], /12/);
  assert.match(cardCaptions2[1], /\+36/);

  const chosenPreviewHash = await canvasHash(desktop, '#choices figure:nth-of-type(2) canvas');
  await desktop.click('#choices figure:nth-of-type(2) button');
  await desktop.waitForFunction(() => document.querySelector('main')?.dataset.phase === 'edit', { timeout: 20000 });
  const originalHashAfterApply = await canvasHash(desktop, '#original');
  assert.equal(originalHashAfterApply, chosenPreviewHash, 'Approved preview must match applied original pixel-for-pixel');
  assert.notEqual(originalHashAfterApply, originalHashBefore, 'Approved apply must update the original drawing');
  await phone.waitForFunction(() => document.getElementById('decision-badge')?.dataset.state === 'applied', { timeout: 10000 });

  await desktop.screenshot({ path: join(OUT_DIR, 'desktop-after-apply.png') });
  await phone.screenshot({ path: join(OUT_DIR, 'phone-after-apply.png') });

  const receipt = {
    generatedAt: new Date().toISOString(),
    browser: 'stock-chrome',
    originalHashBefore,
    originalHashDuringReview,
    originalHashAfterDiscard,
    chosenPreviewHash,
    originalHashAfterApply,
    discardPreservedOriginal: originalHashBefore === originalHashDuringReview && originalHashBefore === originalHashAfterDiscard,
    applyMatchedPreviewExact: originalHashAfterApply === chosenPreviewHash,
    history: bridge.history,
  };
  writeFileSync(join(OUT_DIR, 'slide13-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  await browser.close();
  await bridge.close();
}
