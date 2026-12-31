// macOS smoke test of the packaged Studio, with speech from say and a fake microphone.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const [executablePath, extension] = process.argv.slice(2);
const { chromium } = await import(process.env.PLAYWRIGHT ?? new URL('../../../../doppler/node_modules/playwright/index.mjs', import.meta.url).href);
const folder = await mkdtemp(path.join(os.tmpdir(), 'fawn-studio-'));
const speech = path.join(folder, 'speech.aiff'), mic = path.join(folder, 'mic.wav');
execFileSync('say', ['-v', 'Samantha', '-r', '165', '-o', speech, 'I know exactly what I am going to say.']);
execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', speech, mic]);
const context = await chromium.launchPersistentContext(path.join(folder, 'profile'), { executablePath, headless: false,
  args: ['--headless=new', '--mute-audio', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${mic}`] });
const problems = [];
try {
  context.setDefaultTimeout(8000);
  context.on('request', request => {
    if (/^https?:/.test(request.url())) problems.push(request.url());
  });
  context.on('weberror', error => problems.push(String(error.error())));
  await context.addInitScript(() => {
    const media = navigator.mediaDevices;
    if (!media) return;
    window.opened = 0;
    const open = media.getUserMedia.bind(media);
    media.getUserMedia = async options => {
      window.opened++;
      window.lastMic = await open(options);
      return window.lastMic;
    };
  });
  const popup = await context.newPage();
  await popup.goto('chrome://extensions');
  const id = await popup.evaluate(async () => (await chrome.developerPrivate.getExtensionsInfo())[0].id);
  await popup.goto(`chrome-extension://${id}/popup.html`);
  const [studio] = await Promise.all([context.waitForEvent('page'), popup.locator('#studio').click()]);
  await studio.waitForURL(`chrome-extension://${id}/jinxycat/index.html`);
  await popup.close();
  const status = studio.locator('#status');
  try {
    await studio.locator('#studioMode label').last().click();
    await studio.locator('#run').waitFor();
    assert.equal(await studio.evaluate(() => window.opened), 0);
    await studio.locator('#run').click();
    await status.filter({ hasText: 'Live companion active' }).waitFor();
    await studio.waitForTimeout(3500);
    await studio.locator('#stop').click();
    await studio.locator('#tracks label').last().click();
    const [download] = await Promise.all([studio.waitForEvent('download'), studio.locator('#saveAudio').click()]);
    const bytes = await readFile(await download.path());
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.ok(bytes.length > 48000);
    await studio.reload();
    await studio.locator('#record').click();
    await status.filter({ hasText: 'Read the sentence aloud' }).waitFor();
    await studio.waitForTimeout(3500);
    await studio.locator('#stop').click();
    await studio.locator('#preview').waitFor();
    await studio.locator('#run').click();
    // The looping mic can trigger a take before Playwright observes the listening prompt.
    await status.filter({ hasText: /^(Listening|Live duet active|Ready again)/ }).waitFor();
    await studio.waitForTimeout(3500);
    if (await studio.locator('#stop').isVisible()) await studio.locator('#stop').click();
    await studio.locator('#saveAudio').waitFor();
    const [lab] = await Promise.all([context.waitForEvent('page'), studio.getByText('Waveform Lab').click()]);
    await lab.waitForURL('**/waveform/lab.html');
    const action = lab.locator('#record');
    await lab.locator('#record:enabled').waitFor();
    assert.equal(await lab.evaluate(() => window.opened), 0);
    // Details starts closed: #lead, #score, #stops, #latency are hidden while Record is visible.
    assert.equal(await action.isVisible(), true);
    for (const sel of ['#lead', '#score', '#stops', '#latency']) {
      assert.equal(await lab.locator(sel).isVisible(), false, `${sel} should be hidden before opening Details`);
    }
    // Simple default take works without opening Details: Record -> Stop -> Play + switch stay visible.
    await action.click();
    await lab.locator('#status').filter({ hasText: 'Recording' }).waitFor();
    assert.equal(await action.isVisible(), true);
    assert.equal(await action.innerText(), 'Stop');
    await lab.waitForTimeout(1500);
    await action.click();
    await lab.locator('#review').waitFor();
    assert.equal(await lab.locator('#play').isVisible(), true);
    assert.equal(await lab.locator('#trackSwitch').isVisible(), true);
    for (const sel of ['#lead', '#score', '#stops', '#latency']) {
      assert.equal(await lab.locator(sel).isVisible(), false, `${sel} should stay hidden while Details is closed`);
    }
    await lab.waitForFunction(() => [...document.querySelectorAll('audio')].every(a => a.duration > 0.5));
    // Scrub to midpoint and confirm switching tracks keeps the exact same moment.
    await lab.locator('#scrub').fill('500');
    await lab.locator('#scrub').dispatchEvent('input');
    const beforeSwitch = await lab.locator('#audioActual').evaluate(a => a.currentTime);
    assert.ok(beforeSwitch > 0.2);
    await lab.locator('#trackSwitch label').nth(1).click();
    const afterSwitch = await lab.locator('#audioPredicted').evaluate(a => a.currentTime);
    assert.ok(Math.abs(afterSwitch - beforeSwitch) < 0.05, `switch moved position: ${beforeSwitch} -> ${afterSwitch}`);
    // Open Details like a user and run all lead/score/audio/latency/stops assertions.
    await lab.locator('#details summary').click();
    for (const sel of ['#lead', '#score', '#stops', '#latency']) {
      assert.equal(await lab.locator(sel).isVisible(), true, `${sel} should be visible after opening Details`);
    }
    for (const delay of [10, 100]) {
      await lab.selectOption('#lead', String(delay));
      await action.click();
      await lab.locator('#status').filter({ hasText: 'Recording' }).waitFor();
      await lab.waitForTimeout(1500);
      await action.click();
      await lab.locator('#review').waitFor();
      assert.ok((await lab.locator('#score').innerText()).startsWith(delay + ' ms'));
      await lab.waitForFunction(() => [...document.querySelectorAll('audio')].every(a => a.duration > 0.5));
      const [actual, predicted, gated] = await lab.locator('audio').evaluateAll(nodes => nodes.map(a => a.duration));
      assert.equal(predicted, gated);
      assert.match(await lab.locator('#latency').innerText(),/48 kHz.*unverified/);
      assert.match(await lab.locator('#stops').innerText(),/simulated stops/);
      assert.equal(actual, predicted);
      assert.equal(await lab.evaluate(() => window.lastMic.active), false);
    }
    await action.click();
    await lab.locator('#status').filter({ hasText: 'Recording' }).waitFor();
    // Headless Chromium can keep both tabs visible. Exercise the same event as the recorder test.
    await lab.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await lab.waitForFunction(() => !window.lastMic.active, undefined, { polling: 100 });
    assert.ok(await lab.locator('#review').isHidden());
    await lab.close();
    await studio.locator('#switch').click();
    await studio.waitForURL('**/index.html?lab');
    await studio.waitForLoadState('networkidle');
    assert.deepEqual(problems, []);
    console.log('PASS: local Studio, Any Words, WAV export, Phrase Duet and both labs.');
  } catch (error) {
    console.error(problems, await status.textContent());
    throw error;
  }
} finally {
  await context.close();
  await rm(folder, { recursive: true, force: true });
}
