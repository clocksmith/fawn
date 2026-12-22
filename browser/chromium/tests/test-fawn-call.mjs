// Usage: node test-fawn-call.mjs <Chromium that loads unpacked extensions> <extension folder> <person.y4m> [screenshot folder]
// A stand-in call page on Meet's address: same strict script policy, real WebRTC loopback.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const [executablePath, extension, clip, shots] = process.argv.slice(2);
const { chromium } = await import(process.env.PLAYWRIGHT ?? new URL('../../../../doppler/node_modules/playwright/index.mjs', import.meta.url).href);
const context = await chromium.launchPersistentContext(await mkdtemp(path.join(os.tmpdir(), 'fawn-call-')), {
  executablePath, headless: false, viewport: { width: 960, height: 540 },
  args: ['--headless=new', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${clip}`],
});
try {
  await context.route('https://meet.google.com/**', route => route.fulfill({
    contentType: 'text/html',
    headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'nonce-call' 'strict-dynamic'; style-src 'unsafe-inline'; media-src blob:; require-trusted-types-for 'script'" },
    body: '<!DOCTYPE html><style>body{margin:0;background:#000}video{display:block;width:960px;height:540px}</style><video autoplay muted playsinline></video><script nonce="call">window.page=1</script>',
  }));
  const worker = context.serviceWorkers()[0];
  assert.equal(worker, undefined, 'no background worker');
  const page = await context.newPage(), problems = [], requests = [];
  page.on('console', message => ['warning', 'error'].includes(message.type()) && problems.push(message.text()));
  page.on('pageerror', error => problems.push(String(error.stack)));
  await page.goto('https://meet.google.com/abc-defg-hij');
  page.on('request', request => requests.push(request.url()));
  const joined = await page.evaluate(async () => {
    const camera = await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: 1280, height: 720 } });
    window.camera = camera;
    const [track] = camera.getVideoTracks();
    const a = window.sender = new RTCPeerConnection(), b = window.receiver = new RTCPeerConnection();
    a.onicecandidate = event => b.addIceCandidate(event.candidate);
    b.onicecandidate = event => a.addIceCandidate(event.candidate);
    const video = document.querySelector('video');
    const remote = new MediaStream();
    b.ontrack = event => { remote.addTrack(event.track); video.srcObject = remote; };
    for (const each of camera.getTracks()) a.addTrack(each, camera);
    await a.setLocalDescription(await a.createOffer());
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription);
    // Frames the far side has decoded, and how bright its picture is.
    window.look = async () => {
      const canvas = new OffscreenCanvas(96, 54), context = canvas.getContext('2d');
      context.drawImage(video, 0, 0, 96, 54);
      const { data } = context.getImageData(0, 0, 96, 54);
      let light = 0;
      for (let i = 0; i < data.length; i += 4) light += (data[i] + data[i + 1] + data[i + 2]) / 3;
      const stats = [...(await b.getStats()).values()].find(report => report.type === 'inbound-rtp' && report.kind === 'video');
      return { frames: stats?.framesDecoded ?? 0, width: video.videoWidth, height: video.videoHeight, light: light / (data.length / 4), at: performance.now() };
    };
    return { kinds: camera.getTracks().map(each => each.kind).sort(), label: track.label, deviceId: track.getSettings().deviceId, isTrack: track instanceof MediaStreamTrack };
  });
  assert.deepEqual(joined.kinds, ['audio', 'video']);
  assert.ok(joined.isTrack && joined.label && joined.deviceId, 'the call still sees its camera');
  await page.waitForTimeout(3000);
  const look = () => page.evaluate(() => look());
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, `call-${name}.png`) }); };
  const plain = await look();
  assert.ok(plain.frames > 30, 'the call works while the effect is off');
  await shot('off');

  const extensions = await context.newPage();
  await extensions.goto('chrome://extensions');
  const id = await extensions.evaluate(async () => (await chrome.developerPrivate.getExtensionsInfo())[0].id);
  await extensions.goto(`chrome-extension://${id}/popup.html`);
  if (shots) await extensions.locator('#effects').screenshot({ path: path.join(shots, 'call-popup.png') });
  const session = await context.newCDPSession(page);
  await session.send('Performance.enable');
  const busy = async () => (await session.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'TaskDuration').value;
  const measure = async ms => {
    const before = await look(), start = await busy();
    await page.waitForTimeout(ms);
    const after = await look(), work = await busy() - start;
    return { ...after, load: work / (after.at - before.at) * 1000, fps: (after.frames - before.frames) / (after.at - before.at) * 1000 };
  };
  const seen = { off: await measure(2000) };
  for (const effect of ['flow', 'wave', 'particles']) {
    await extensions.locator(`[data-effect=${effect}]`).click();
    await page.waitForTimeout(effect === 'flow' ? 6500 : 5000);
    seen[effect] = await measure(2000);
    await shot(effect);
    assert.ok(seen[effect].fps > 12, `${effect} reaches the far side at ${seen[effect].fps.toFixed(1)} fps ${problems.join(' | ')}`);
  }
  for (const effect of ['flow', 'wave', 'particles'])
    assert.ok(seen[effect].light < plain.light * 0.75 && seen[effect].light > 4, `the far side receives ${effect}`);
  // The call may resize its camera while the effect is on.
  const resized = await page.evaluate(async () => {
    const [track] = camera.getVideoTracks();
    await track.applyConstraints({ width: { exact: 320 }, height: { exact: 180 } });
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = new MediaStream([track]);
    await video.play();
    for (let i = 0; i < 60 && video.videoWidth !== 320; i++) await new Promise(resolve => setTimeout(resolve, 100));
    return [video.videoWidth, video.videoHeight, track.getSettings().width, track.getSettings().height];
  });
  assert.deepEqual(resized, [320, 180, 320, 180], 'the effect follows the camera size');
  // The popup page is in front, so the call tab has been in the background throughout.
  const hidden = await page.evaluate(() => document.visibilityState);
  await extensions.locator('[data-effect=""]').click();
  await page.waitForTimeout(2500);
  const off = await look();
  await shot('off-again');
  assert.ok(Math.abs(off.light - plain.light) < plain.light * 0.1, 'Off returns the plain camera');
  const released = await page.evaluate(async () => {
    const [track] = camera.getVideoTracks();
    const copies = [track.clone(), camera.clone().getVideoTracks()[0], new MediaStream([track]).clone().getVideoTracks()[0]];
    track.stop();
    const states = [track.readyState];
    // Each copy must outlive the ones before it, and still deliver frames.
    for (const copy of copies) {
      const reader = new MediaStreamTrackProcessor({ track: copy }).readable.getReader();
      let frames = 0;
      for (const end = performance.now() + 700; performance.now() < end;) {
        const { done, value } = await reader.read();
        if (done) break;
        value.close();
        frames++;
      }
      states.push(frames > 5 && copy.readyState);
      await reader.cancel();
      copy.stop();
    }
    return [...states, ...copies.map(copy => copy.readyState)];
  });
  assert.deepEqual(released, ['ended', 'live', 'live', 'live', 'ended', 'ended', 'ended']);
  // With an effect already chosen, the plain camera is never sent: not at the start, nor after a failure.
  await extensions.locator('[data-effect=flow]').click();
  const covered = await context.newPage();
  covered.on('pageerror', error => problems.push(String(error.stack)));
  await covered.goto('https://meet.google.com/abc-defg-hij');
  const lights = await covered.evaluate(async () => {
    const makeDevice = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) { return window.device = await makeDevice.apply(this, args); };
    const [track] = (await navigator.mediaDevices.getUserMedia({ video: true })).getVideoTracks();
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    const context = new OffscreenCanvas(32, 24).getContext('2d', { willReadFrequently: true });
    const watch = async ms => {
      const seen = [];
      for (const end = performance.now() + ms; performance.now() < end;) {
        const { value } = await reader.read();
        context.drawImage(value, 0, 0, 32, 24);
        value.close();
        const { data } = context.getImageData(0, 0, 32, 24);
        let light = 0;
        for (let i = 0; i < data.length; i += 4) light += (data[i] + data[i + 1] + data[i + 2]) / 3;
        seen.push(light / (data.length / 4));
      }
      return seen;
    };
    const start = await watch(5000);
    GPUAdapter.prototype.requestDevice = async () => { throw Error('no device'); };
    device.destroy();
    return { start, failed: await watch(1500) };
  });
  assert.ok(lights.start[0] < 2, 'the first frame is covered');
  assert.ok(Math.max(...lights.start) < plain.light * 0.75 && lights.start.at(-1) > 10, 'only the effect follows');
  assert.ok(lights.failed.length > 15 && lights.failed.at(-1) < 2 && Math.max(...lights.failed) < plain.light * 0.75, 'a failure stays covered');
  assert.deepEqual(problems, []);
  assert.deepEqual(requests, [], 'the extension makes no requests');
  console.log('PASS', JSON.stringify({ size: [off.width, off.height], hidden,
    ...Object.fromEntries(Object.entries(seen).map(([key, value]) => [key, `${value.fps.toFixed(1)} fps, brightness ${value.light.toFixed(0)}, main thread ${Math.round(value.load * 100)}%`])) }));
} finally {
  await Promise.race([context.close(), new Promise(resolve => setTimeout(resolve, 3000))]);
}
process.exit(process.exitCode);
