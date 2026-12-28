// node tests/test-fawn-recorder.mjs <chrome> <page URL> [camera.y4m]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const { chromium } = await import(process.env.PLAYWRIGHT ?? new URL('../../../../doppler/node_modules/playwright/index.mjs', import.meta.url).href);
const [executablePath, url, clip] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath, headless: true, args: [
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--enable-unsafe-webgpu',
  ...(clip ? [`--use-file-for-fake-video-capture=${clip}`] : []),
] });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (/fawn-voice/.test(req.url())) requests.push(req.url()); });
  await page.addInitScript(() => {
    window.inputs = [];
    const devices = navigator.mediaDevices;
    const open = devices.getUserMedia.bind(devices);
    devices.getUserMedia = constraints => {
      window.inputs.push(constraints);
      return open(constraints);
    };
    localStorage.setItem('fawn-voice-mode', 'unison'); // returning visitor
  });
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  const record = page.locator('#video');
  assert.equal(await page.locator('#voices, #mic, #listen').count(), 0);
  for (const [width, height] of [[960, 600], [375, 720]]) {
    await page.setViewportSize({ width, height });
    for (const id of ['camera', 'video']) {
      const bounds = await page.locator('#' + id).boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y >= 0 && bounds.y + bounds.height <= height);
    }
    await page.mouse.move(100, 200);
    await record.click();
    await page.getByText('Stop and save', { exact: true }).waitFor();
    await page.waitForTimeout(1700);
    const [file] = await Promise.all([page.waitForEvent('download'), width === 960 ? record.click() : page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    })]);
    const tracks = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', await file.path()], { encoding: 'utf8' });
    assert.equal(tracks.trim(), 'video');
  }
  assert.ok(await page.evaluate(() => inputs.every(input => !input.audio)));
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  console.log('PASS: both exports contain video only, with no microphone requests or voice assets.');
} finally {
  await browser.close();
}
