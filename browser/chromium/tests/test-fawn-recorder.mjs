// Record on the page with each sound choice, using a fake camera and synthetic speech as the microphone (macOS `say`).
// node test-fawn-recorder.mjs <chrome> <http page URL> <person.y4m>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const { chromium } = await import(process.env.PLAYWRIGHT ?? new URL('../../../../doppler/node_modules/playwright/index.mjs', import.meta.url).href);
const [executablePath, url, clip] = process.argv.slice(2);
const folder = await mkdtemp(path.join(os.tmpdir(), 'fawn-recorder-')), speech = path.join(folder, 'mic');
execFileSync('say', ['-v', 'Samantha', '-r', '190', '-o', `${speech}.aiff`, 'Honestly, the best part of the whole trip was that bakery behind the station.']);
execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', `${speech}.aiff`, `${speech}.wav`]);
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  `--use-file-for-fake-video-capture=${clip}`, `--use-file-for-fake-audio-capture=${speech}.wav`] });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => ['error', 'warning'].includes(message.type()) && errors.push(message.text()));
  await page.addInitScript(() => {
    window.sounds = []; window.contexts = [];
    const open = MediaDevices.prototype.getUserMedia, Native = AudioContext;
    MediaDevices.prototype.getUserMedia = async function (options) {
      if (options.audio && window.refuse) throw new DOMException('no', 'NotAllowedError');
      if (options.audio && window.hold) await window.hold;
      const stream = await open.call(this, options);
      sounds.push(...stream.getAudioTracks());
      return stream;
    };
    window.AudioContext = class extends Native { constructor(...args) { super(...args); contexts.push(this); } };
  });
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  const more = page.locator('#canvas-settings > summary'), video = page.locator('#video');
  const open = async () => { await page.mouse.move(300 + Math.random() * 50, 200); if (!await page.locator('#canvas-settings').evaluate(panel => panel.open)) await more.click(); };
  async function record(choice, during) {
    await open();
    await page.locator(`[data-voice="${choice}"]`).click();
    if (process.env.SHOT && choice === 'unison') { await page.waitForTimeout(700); await page.screenshot({ path: process.env.SHOT }); }
    await video.click();
    await page.waitForFunction(() => document.querySelector('#video').textContent === 'Stop and save');
    await page.waitForTimeout(5200);
    await open();
    await during?.();
    const [download] = await Promise.all([page.waitForEvent('download'), video.click()]);
    const bytes = await readFile(await download.path());
    // Samantha speaks near 170 Hz and her companion near 105 Hz, so sound near 105 Hz is the companion's.
    return page.evaluate(async data => {
      const blob = await (await fetch(`data:video/webm;base64,${data}`)).blob(), film = document.createElement('video');
      film.src = URL.createObjectURL(blob);
      await new Promise((resolve, reject) => { film.onloadeddata = resolve; film.onerror = () => reject(Error('unplayable')); });
      const width = film.videoWidth;
      const decoder = new OfflineAudioContext(1, 48000, 48000);
      let audio;
      try { audio = await decoder.decodeAudioData(await blob.arrayBuffer()); } catch { return { width, seconds: 0 }; }
      const low = new OfflineAudioContext(1, audio.length, 48000), source = low.createBufferSource();
      source.buffer = audio;
      let tail = source;
      for (let i = 0; i < 6; i++) { const filter = low.createBiquadFilter(); filter.frequency.value = 105; filter.Q.value = -3; tail.connect(filter); tail = filter; }
      tail.connect(low.destination);
      source.start();
      const rms = samples => Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
      return { width, seconds: audio.duration, level: rms(audio.getChannelData(0)), low: rms((await low.startRendering()).getChannelData(0)) };
    }, bytes.toString('base64'));
  }
  const released = () => page.evaluate(() => [sounds.every(track => track.readyState === 'ended'), contexts.every(context => context.state === 'closed')]);

  const silent = await record('', async () => assert.ok(await page.locator('[data-voice=unison]').isDisabled()));
  assert.equal(silent.seconds, 0);
  assert.deepEqual(await page.evaluate(() => [sounds.length, contexts.length]), [0, 0], 'Silent never asks for the microphone');
  page.on('request', request => requests.push(request.url()));
  const solo = await record('solo'), unison = await record('unison');
  for (const take of [solo, unison]) assert.ok(take.width > 0 && take.seconds > 4.5 && take.level > 0.01, JSON.stringify(take));
  assert.ok(unison.low / unison.level > solo.low / solo.level * 1.3, `the companion is in the file: ${JSON.stringify({ solo, unison })}`);
  assert.deepEqual(await released(), [true, true], 'the microphone closes with the recording');

  // Stopping before the microphone answers leaves nothing open.
  await open();
  await page.evaluate(() => { window.hold = new Promise(resolve => { window.answer = resolve; }); });
  await video.click();
  await open();
  await video.click();
  await page.evaluate(() => { answer(); window.hold = null; });
  await page.waitForTimeout(400);
  assert.deepEqual(await released(), [true, true]);
  assert.equal(await video.textContent(), 'Record');
  await page.evaluate(() => { window.refuse = true; });
  await open();
  await video.click();
  await page.waitForFunction(() => document.querySelector('#export-status').textContent.includes('Microphone access is blocked.'));
  assert.deepEqual(await released(), [true, true]);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  assert.equal(await page.locator('[data-voice=unison]').getAttribute('aria-pressed'), 'true', 'the choice is remembered');
  assert.equal(await page.evaluate(() => sounds.length), 0, 'and opens nothing by itself');
  assert.deepEqual(errors, []);
  const origin = new URL(url).origin;
  assert.deepEqual(requests.filter(each => !each.startsWith(origin) && !/^(blob|data):/.test(each)), [], 'nothing leaves the page');
  console.log('PASS', JSON.stringify({ silent, solo, unison }));
} finally {
  await Promise.race([browser.close(), new Promise(resolve => setTimeout(resolve, 3000))]);
}
process.exit(process.exitCode);
