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
    const connect = AudioNode.prototype.connect;
    // Sample the actual speaker branch, independent of the exported track.
    AudioNode.prototype.connect = function (destination, ...ports) {
      if (destination === this.context.destination && this.context instanceof AudioContext) {
        const tap = this.context.createAnalyser();
        connect.call(this, tap);
        const data = new Float32Array(tap.fftSize);
        window.speakerPeak = () => {
          tap.getFloatTimeDomainData(data);
          return Math.max(...data.map(Math.abs));
        };
      }
      return connect.call(this, destination, ...ports);
    };
    const open = MediaDevices.prototype.getUserMedia, Native = AudioContext;
    MediaDevices.prototype.getUserMedia = async function (options) {
      if (options.video && window.refuseCamera) throw window.refuseCamera++, new DOMException('no', 'NotAllowedError');
      if (options.audio && !options.audio.echoCancellation) throw Error('Missing echo cancellation');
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
  const video = page.locator('#video'), mic = page.locator('#mic'), listen = page.locator('#listen');
  const wake = () => page.mouse.move(300 + Math.random() * 50, 200);
  const hide = hidden => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  async function controls() {
    assert.equal(await page.locator('#canvas-settings').evaluate(panel => panel.open), false);
    for (const selector of ['#camera', '#mic', '#video', '[data-voice=unison]', '#listen']) {
      const bounds = await page.locator(selector).boundingBox();
      const { width, height } = page.viewportSize();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width &&
        bounds.y >= 0 && bounds.y + bounds.height <= height, selector);
    }
  }
  await controls();
  const pressed = () => page.locator('#voices [aria-pressed=true]').getAttribute('data-voice');
  assert.equal(await pressed(), 'unison', 'a first visit starts on Unison');
  assert.equal(await page.evaluate(() => sounds.length), 0, 'without opening the microphone');
  async function record(choice, during) {
    await wake();
    await page.locator(`[data-voice="${choice}"]`).click();
    if (choice) await page.waitForFunction(() => document.querySelector('#mic').dataset.state === 'on');
    if (process.env.SHOT && choice === 'unison') { await page.waitForTimeout(700); await page.screenshot({ path: process.env.SHOT }); }
    await video.click();
    await page.waitForFunction(() => document.querySelector('#video').textContent === 'Stop and save');
    await page.waitForTimeout(5200);
    await wake();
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
  const solo = await record('solo');
  assert.deepEqual(await released(), [false, false], 'recording borrows the live input');
  assert.equal(await page.evaluate(() => speakerPeak()), 0, 'no delayed dry speech on the speaker');
  await page.locator('[data-voice=unison]').click();
  await page.waitForFunction(() => speakerPeak() > 0.005);
  await listen.click();
  await page.waitForTimeout(250);
  assert.ok(await page.evaluate(() => speakerPeak() < 0.00001), 'speaker muted');
  const unison = await record('unison');
  assert.equal(await page.evaluate(() => sounds.length), 1, 'Solo, Unison and Record share one input');
  await listen.click();
  await page.waitForFunction(() => speakerPeak() > 0.005);
  await hide(true);
  await hide(false);
  for (const take of [solo, unison]) assert.ok(take.width > 0 && take.seconds > 4.5 && take.level > 0.01, JSON.stringify(take));
  assert.ok(unison.low / unison.level > solo.low / solo.level * 1.3, `the companion is in the file: ${JSON.stringify({ solo, unison })}`);
  assert.deepEqual(await released(), [true, true], 'a hidden page releases a live preview');

  // Stopping before the microphone answers leaves nothing open.
  await wake();
  await page.evaluate(() => { window.hold = new Promise(resolve => { window.answer = resolve; }); });
  await video.click();
  await wake();
  await video.click();
  await page.evaluate(() => { answer(); window.hold = null; });
  await page.waitForTimeout(400);
  assert.deepEqual(await released(), [true, true]);
  assert.equal(await video.textContent(), 'Record');
  // So does stopping after it answers, while the sound is still loading.
  const holdSound = () => page.evaluate(() => {
    const add = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = async function (url) { await new Promise(resolve => { window.load = resolve; }); AudioWorklet.prototype.addModule = add; return add.call(this, url); };
  });
  await holdSound();
  const before = await page.evaluate(() => sounds.length);
  await wake();
  await video.click();
  await page.waitForFunction(count => sounds.length > count, before);
  await page.waitForTimeout(200);
  await wake();
  await video.click();
  assert.deepEqual(await released(), [true, true], 'the microphone does not wait for the sound to load');
  await page.evaluate(() => load());
  await page.waitForTimeout(400);
  assert.equal(await video.textContent(), 'Record');
  // Hiding the page saves the recording and closes the microphone.
  await wake();
  await video.click();
  await page.waitForFunction(() => document.querySelector('#video').textContent === 'Stop and save');
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForEvent('download'), hide(true)]);
  assert.deepEqual(await released(), [true, true]);
  // An answer that arrives while the page is hidden is let go too.
  await hide(false);
  await page.evaluate(() => { window.hold = new Promise(resolve => { window.answer = resolve; }); });
  await wake();
  await video.click();
  await hide(true);
  const granted = await page.evaluate(() => { answer(); window.hold = null; return sounds.length; });
  await page.waitForFunction(count => sounds.length > count, granted);
  await page.waitForTimeout(400);
  assert.deepEqual(await released(), [true, true]);
  assert.equal(await video.textContent(), 'Record');
  await hide(false);
  // A microphone lost while the sound loads leaves a recording of the picture alone.
  await holdSound();
  await page.evaluate(() => { window.load = null; });
  await wake();
  await video.click();
  await page.waitForFunction(() => window.load);
  await page.evaluate(() => { sounds.at(-1).stop(); load(); });
  await page.waitForFunction(() => document.querySelector('#export-status').textContent === 'Recording without sound. The microphone stopped.');
  assert.deepEqual(await released(), [true, true]);
  await page.waitForTimeout(1000);
  await wake();
  const [mute] = await Promise.all([page.waitForEvent('download'), video.click()]);
  const muteFilm = await page.evaluate(async data => {
    const film = document.createElement('video');
    film.src = `data:video/webm;base64,${data}`;
    await new Promise((resolve, reject) => { film.onloadeddata = resolve; film.onerror = () => reject(Error('unplayable')); });
    return { width: film.videoWidth, tracks: film.captureStream().getTracks().map(track => track.kind) };
  }, (await readFile(await mute.path())).toString('base64'));
  assert.ok(muteFilm.width > 0);
  assert.deepEqual(muteFilm.tracks, ['video']);
  // Losing the microphone keeps the picture and says so.
  await wake();
  await video.click();
  await page.waitForFunction(() => document.querySelector('#video').textContent === 'Stop and save');
  await page.evaluate(() => sounds.at(-1).dispatchEvent(new Event('ended')));
  assert.equal(await page.locator('#export-status').textContent(), 'The microphone stopped. Still recording.');
  await page.waitForTimeout(1000);
  await wake();
  await Promise.all([page.waitForEvent('download'), video.click()]);
  await page.evaluate(() => { window.refuse = true; });
  await wake();
  await video.click();
  await page.waitForFunction(() => document.querySelector('#export-status').textContent === 'Recording without sound. Microphone access is blocked.');
  assert.deepEqual(await released(), [true, true]);
  await page.waitForTimeout(1000);
  await wake();
  await Promise.all([page.waitForEvent('download'), video.click()]);
  await page.waitForFunction(() => document.querySelector('#export-status').textContent === 'Animation exported without sound.');
  // Allowing the microphone again needs no reload, a refused camera does not stop the sound, and a phone has room for it all.
  await page.evaluate(() => { window.refuse = false; window.refuseCamera = 1; });
  await page.setViewportSize({ width: 412, height: 915 });
  await controls();
  await page.locator('#camera').click();
  await page.evaluate(() => localStorage.removeItem('fawn-camera'));
  const phone = await record('unison');
  assert.ok(phone.seconds > 4.5 && phone.level > 0.01, JSON.stringify(phone));
  assert.equal(await page.locator('#camera').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => refuseCamera), 2, 'Record asks for a camera nobody turned off');
  await hide(true);
  await hide(false);
  assert.deepEqual(await released(), [true, true]);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  assert.equal(await page.locator('[data-voice=unison]').getAttribute('aria-pressed'), 'true', 'the choice is remembered');
  assert.equal(await page.evaluate(() => sounds.length), 0, 'and opens nothing by itself');
  await wake();
  await mic.click();
  await page.waitForFunction(() => window.speakerPeak?.() > 0.005);
  assert.equal(await video.textContent(), 'Record', 'Unison is audible without recording');
  await mic.click();
  assert.deepEqual(await released(), [true, true], 'Mic off releases audio without Record');
  await page.locator('[data-voice=""]').click();
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  assert.equal(await pressed(), '', 'a saved Silent stays Silent');
  // Turning the microphone off, now or in an older version, does not change where the next visit starts.
  await page.evaluate(() => { localStorage.removeItem('fawn-voice-mode'); localStorage.setItem('fawn-voice', ''); });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  assert.equal(await pressed(), 'unison');
  await mic.click();
  await page.waitForFunction(() => document.querySelector('#mic').dataset.state === 'on');
  await mic.click();
  assert.equal(await pressed(), '');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'WebGPU active');
  assert.equal(await pressed(), 'unison', 'Mic off is not remembered');
  // Leaving mid-recording closes everything once.
  await wake();
  await page.locator('[data-voice=unison]').click();
  await page.evaluate(() => { window.hold = null; });
  await video.click();
  await page.waitForFunction(() => document.querySelector('#video').textContent === 'Stop and save');
  await page.waitForTimeout(500);
  await page.evaluate(() => dispatchEvent(new Event('pagehide')));
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => sounds.length), 1);
  assert.deepEqual(await released(), [true, true]);
  assert.deepEqual(errors, []);
  const origin = new URL(url).origin;
  assert.deepEqual(requests.filter(each => !each.startsWith(origin) && !/^(blob|data):/.test(each)), [], 'nothing leaves the page');
  console.log('PASS', JSON.stringify({ silent, solo, unison }));
} finally {
  await Promise.race([browser.close(), new Promise(resolve => setTimeout(resolve, 3000))]);
}
process.exit(process.exitCode);
