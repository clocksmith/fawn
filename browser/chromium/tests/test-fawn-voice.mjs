// Usage (macOS, for its `say` voices): node test-fawn-voice.mjs <Chromium that loads unpacked extensions> <extension folder> <person.y4m>
// Unrehearsed sentences and a mock microphone: the companion and the call entry, not a live call.
// Optional: HUMAN=<recording of a person>, WHISPER=<whisper.cpp model> to check that its words survive.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
const [executablePath, extension, clip] = process.argv.slice(2);
const RATE = 48000, folder = await mkdtemp(path.join(os.tmpdir(), 'fawn-voice-'));
const root = path.resolve(import.meta.dirname, '..');
const { MelFrontend } = await import(path.join(root, 'jinxycat/unison.mjs'));
async function speak(name, voice, words, speed) {
  const file = path.join(folder, `${name}.aiff`);
  execFileSync('say', ['-v', voice, '-r', String(speed), '-o', file, words]);
  return decode(file);
}
async function decode(input) {
  const file = path.join(folder, path.basename(input));
  execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${RATE}`, '-c', '1', input, `${file}.wav`]);
  const bytes = await readFile(`${file}.wav`);
  let at = 12;
  while (bytes.toString('latin1', at, at + 4) !== 'data') at += 8 + bytes.readUInt32LE(at + 4);
  const size = bytes.readUInt32LE(at + 4), samples = new Float32Array(size >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(at + 8 + i * 2) / 32768;
  return samples;
}
const SENTENCES = [
  ['Samantha', 190, 'Okay, so I was thinking we could move the meeting to Thursday, because Friday is a complete disaster for everyone.'],
  ['Daniel', 180, 'Honestly, the best part of the whole trip was finding that tiny bakery behind the station.'],
  ['Kathy', 170, 'Can you share your screen? I want to check the numbers in the second column before we send it.'],
];
const spoken = await Promise.all(SENTENCES.map(([voice, speed, words], i) => speak(`s${i}`, voice, words, speed)));
if (process.env.HUMAN) spoken.push(await decode(process.env.HUMAN));
// Room tone rather than digital zero, as a microphone gives.
const quiet = (seconds, level = 0.0002) => Float32Array.from({ length: Math.round(seconds * RATE / 128) * 128 }, (_, i) => level * Math.sin(i * 12.9898) * Math.cos(i * 0.233));
const join = (...parts) => {
  const all = new Float32Array(Math.ceil(parts.reduce((sum, part) => sum + part.length, 0) / 128) * 128);
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
};
async function save(file, samples) {
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples.length * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, i) => wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), 44 + i * 2));
  await writeFile(file, wav);
}

// ---- The worklet itself, sample by sample ----
let Processor;
vm.runInNewContext(await readFile(path.join(extension, 'voice-worklet.js'), 'utf8'), {
  sampleRate: RATE, Float32Array, Float64Array, Uint8Array, Uint16Array, Int32Array, Math, Number, String, Object, Array, Map, Infinity,
  AudioWorkletProcessor: class { constructor() { this.port = { postMessage: message => messages.push(message) }; } },
  registerProcessor: (name, each) => { Processor = each; },
});
const messages = [];
function run(mic, { on = true, leadS = 0, predict = false, before = () => {}, monitor } = {}) {
  const voice = new Processor(), out = new Float32Array(mic.length), costs = [];
  voice.port.onmessage({ data: { on, leadS, predict } });
  for (let i = 0; i < mic.length; i += 128) {
    before(voice, i);
    const start = performance.now();
    const outputs = [[out.subarray(i, i + 128)]];
    if (monitor) outputs.push([monitor.subarray(i, i + 128)]);
    voice.process([[mic.subarray(i, i + 128)]], outputs);
    costs.push(performance.now() - start);
  }
  assert.ok(out.every(value => Math.abs(value) <= 1), 'the sum never clips');
  return { out, added: out.map((value, i) => value - mic[i]), costs };
}
const rms = samples => Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
// How late the companion's loudness follows the person's, from 1 ms envelopes.
function lag(a, b) {
  const envelope = x => {
    const e = Array.from({ length: Math.floor(x.length / 48) }, (_, i) => rms(x.subarray(i * 48, i * 48 + 48)) ** 2);
    return e.map((_, i) => Math.log(0.01 + Math.sqrt(e.slice(Math.max(0, i - 7), i + 1).reduce((s, v) => s + v, 0))));
  };
  const x = envelope(a), y = envelope(b);
  let best = -1, at = 0;
  for (let k = -20; k <= 80; k++) {
    let sx = 0, sy = 0, xy = 0, xx = 0, yy = 0, n = 0;
    for (let i = 80; i < x.length - 80; i++) { const p = x[i], q = y[i + k]; sx += p; sy += q; xy += p * q; xx += p * p; yy += q * q; n++; }
    const match = (xy - sx * sy / n) / Math.sqrt((xx - sx * sx / n) * (yy - sy * sy / n));
    if (match > best) { best = match; at = k; }
  }
  return [at, best];
}
function pitch(samples) {
  const frontend = new MelFrontend(RATE), found = [];
  for (let i = 0; i + 240 <= samples.length; i += 240) {
    const { voicing, pitchHz, hpRms } = frontend.push(samples.subarray(i, i + 240));
    if (voicing > 0.6 && pitchHz && hpRms > 0.01) found.push(pitchHz);
  }
  return found.sort((a, b) => a - b)[found.length >> 1];
}
const results = [];
// The page has a second, companion-only output. No dry speech may return to the speaker.
const sample = join(spoken[0]), monitor = new Float32Array(sample.length);
run(sample, { on: false, monitor });
assert.equal(rms(monitor), 0, 'Solo sends no samples to the speaker');
const monitored = run(sample, { monitor });
assert.deepEqual(monitored.out, run(sample).out, 'monitoring does not alter the mix');
assert.ok(rms(monitor) > 0.005);
const matchesMix = (out, partner) => out.every((mixed, i) => {
  const sum = sample[i] + partner[i];
  const over = Math.abs(sum) - 0.8, limited = partner[i] && over > 0 ? Math.sign(sum) * (0.8 + 0.2 * Math.tanh(over / 0.2)) : sum;
  return Math.abs(mixed - limited) < 1e-5 && Math.abs(mixed) <= 1;
});
assert.ok(matchesMix(monitored.out, monitor), 'with leadS=0 the monitor equals the reactive companion');
// With a live device horizon, only output 1 (monitor) predicts through steady vowels; output 0 (recording/call) stays identical.
{
  const leadS = 0.054, leadHops = Math.round(leadS * 200);
  const ledMonitor = new Float32Array(sample.length);
  const led = run(sample, { leadS, monitor: ledMonitor });
  const selected = run(sample, { leadS, predict: true });
  assert.ok(matchesMix(selected.out, ledMonitor), 'Predict mixes the same partner heard in headphones');
  assert.notDeepEqual(selected.out, monitored.out, 'Predict sends the led companion to the call');
  assert.deepEqual(led.out, monitored.out, 'monitor lead never alters output 0 (recording/call mix)');
  assert.ok(rms(ledMonitor) > 0.005);
  // Voiced vowel gliding 135 -> 205 -> 135 Hz: prediction must beat reactive hold at t + 54 ms and survive the reversal.
  const glide = join(quiet(0.2), Float32Array.from({ length: Math.ceil(1.8 * RATE / 128) * 128 }, (() => {
    let phase = 0;
    return (_, i) => {
      const t = i / RATE;
      const f0 = t < 0.4 ? 135 : t < 1.0 ? 135 + 70 * (t - 0.4) / 0.6 : t < 1.6 ? 205 - 70 * (t - 1.0) / 0.6 : 135;
      phase += 2 * Math.PI * f0 / RATE;
      let s = 0;
      for (let h = 1; h <= 8; h++) s += (h === 2 ? 0.85 : h === 3 ? 0.6 : 1 / (h * 1.15)) * Math.sin(h * phase);
      return s * 0.056;
    };
  })()), quiet(0.4));
  const holdMon = new Float32Array(glide.length), predMon = new Float32Array(glide.length);
  run(glide, { leadS: 0, monitor: holdMon });
  run(glide, { leadS, monitor: predMon });
  const track = buf => {
    const fe = new MelFrontend(RATE), hops = [];
    for (let i = 0; i + 240 <= buf.length; i += 240) {
      const r = fe.push(buf.subarray(i, i + 240));
      hops.push(r.voicing >= 0.5 && r.hpRms > 0.005 ? r.pitchHz : 0);
    }
    return hops;
  };
  const hHops = track(holdMon), pHops = track(predMon);
  let errHold = 0, errPred = 0, revHold = 0, revPred = 0, n = 0, nRev = 0;
  for (let k = 130; k + leadHops < 340; k++) {
    const target = hHops[k + leadHops], ch = hHops[k], cp = pHops[k];
    if (!target || !ch || !cp) continue;
    const eh = 1200 * Math.log2(ch / target), ep = 1200 * Math.log2(cp / target);
    errHold += eh * eh; errPred += ep * ep; n++;
    if (k >= 230 && k <= 270) { revHold += eh * eh; revPred += ep * ep; nRev++; }
  }
  const holdCents = Math.sqrt(errHold / n), predCents = Math.sqrt(errPred / n);
  const revHoldCents = Math.sqrt(revHold / nRev), revPredCents = Math.sqrt(revPred / nRev);
  assert.ok(predCents < holdCents * 0.75, `steady-vowel glide prediction beats hold (${predCents.toFixed(1)} vs ${holdCents.toFixed(1)} cents)`);
  assert.ok(revPredCents <= revHoldCents, `pitch reversal does not overshoot hold (${revPredCents.toFixed(1)} vs ${revHoldCents.toFixed(1)} cents)`);
  // Cutting to silence mid-vowel while steady-vowel prediction is active must still stop within 15 ms.
  const cut = Math.round(1.15 * RATE / 128) * 128;
  const cutWave = join(glide.subarray(0, cut), quiet(0.5)), cutMon = new Float32Array(cutWave.length);
  let steadyAtCut = 0;
  run(cutWave, { leadS, monitor: cutMon, before(node, at) { if (at === cut - 128) steadyAtCut = node.companion.steady; } });
  let last = cut;
  for (let k = cut; k < cutMon.length; k++) if (Math.abs(cutMon[k]) > 0.002) last = k;
  const vowelStopMs = (last - cut) / RATE * 1000;
  assert.ok(steadyAtCut >= 0.8, `prediction active before mid-vowel cut (steady=${steadyAtCut.toFixed(2)})`);
  assert.ok(vowelStopMs <= 15, `mid-vowel stop stays within 15 ms (${vowelStopMs.toFixed(1)} ms)`);
  console.log(`ok: steady-vowel monitor prediction (${holdCents.toFixed(1)} -> ${predCents.toFixed(1)} cents on glide, ${revHoldCents.toFixed(1)} -> ${revPredCents.toFixed(1)} on reversal, ${vowelStopMs.toFixed(1)} ms mid-vowel stop)`);
}
for (const [i, voice] of spoken.entries()) {
  const mic = join(quiet(0.5), voice, quiet(1));
  assert.deepEqual(run(mic, { on: false }).out, mic, 'off: the microphone is untouched, sample for sample');
  const { added, costs } = run(mic), [late, match] = lag(mic, added), from = pitch(mic), to = pitch(added);
  assert.ok(late >= 0 && late <= 30 && match > 0.9, `follows closely: ${late} ms, ${match.toFixed(2)}`);
  assert.ok(Math.abs(Math.log2(to / from)) > 0.4, `a different register: ${from | 0} to ${to | 0} Hz`);
  assert.ok(rms(added.subarray(0, RATE / 2)) < 1e-4 && rms(added.subarray(-RATE * 0.9)) < 1e-4, 'silent when the person is');
  // Interrupt mid-word: from a loud moment, straight to room tone.
  let cut = Math.round(RATE * 1.6 / 128) * 128;
  while (rms(mic.subarray(cut - 512, cut)) < 0.03) cut += 128;
  const stopped = run(join(mic.subarray(0, cut), quiet(1))).added;
  let last = cut;
  stopped.forEach((value, k) => { if (k >= cut && Math.abs(value) > 0.002) last = k; });
  const stopMs = (last - cut) / RATE * 1000;
  assert.ok(stopMs < 30, `stops at once: ${stopMs.toFixed(0)} ms`);
  const off = run(mic, { before(node, at) { if (at === cut) node.port.onmessage({ data: { on: false } }); } }).added;
  assert.equal(rms(off.subarray(cut + RATE * 0.03)), 0, 'Solo removes the companion within 30 ms');
  // Steady background noise 20 dB under the voice must not hold the companion open.
  const noise = quiet(mic.length / RATE, rms(voice) * 0.2), noisy = run(join(mic.map((x, k) => x + noise[k % noise.length]))).added;
  const sorted = [...costs].sort((a, b) => a - b), worst = sorted[Math.floor(sorted.length * 0.999)];
  assert.ok(worst < 128 / RATE * 500, `each 2.67 ms audio block leaves room: ${worst.toFixed(2)} ms`);
  results.push({ voice: SENTENCES[i]?.[0] ?? 'human', lagMs: late, stopMs: Math.round(stopMs), hz: [Math.round(from), Math.round(to)],
    noiseLeak: +(rms(noisy.subarray(-RATE * 0.5)) / rms(voice)).toFixed(3), blockMs: +worst.toFixed(2) });
  if (process.env.WHISPER) {
    const hear = async (name, samples) => {
      const file = path.join(folder, `${name}${i}.wav`);
      await save(file, samples);
      execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', file, `${file}.16.wav`]);
      return execFileSync('whisper-cli', ['-m', process.env.WHISPER, '-nt', '-np', '-f', `${file}.16.wav`], { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString().toLowerCase().replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(Boolean);
    };
    const [person, companion] = [await hear('person', mic), await hear('companion', added)];
    const row = Array.from({ length: companion.length + 1 }, (_, k) => k);
    person.forEach((word, a) => {
      let corner = row[0];
      row[0] = a + 1;
      companion.forEach((heard, b) => { const next = Math.min(row[b + 1] + 1, row[b] + 1, corner + (heard !== word)); corner = row[b + 1]; row[b + 1] = next; });
    });
    results.at(-1).wordsChanged = `${row.at(-1)} of ${person.length}`;
    assert.ok(row.at(-1) / person.length <= 0.15, `the companion stays intelligible: ${companion.join(' ')}`);
  }
}
assert.ok(messages.every(message => message.ready), JSON.stringify(messages));
console.table(results);

// ---- The popup and the call entry ----
const loop = join(quiet(0.8), spoken[1], quiet(0.8));
await save(path.join(folder, 'mic.wav'), loop);
const { chromium } = await import(process.env.PLAYWRIGHT ?? new URL('../../../../doppler/node_modules/playwright/index.mjs', import.meta.url).href);
const context = await chromium.launchPersistentContext(path.join(folder, 'profile'), { executablePath, headless: false,
  args: ['--headless=new', '--mute-audio', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${clip}`, `--use-file-for-fake-audio-capture=${path.join(folder, 'mic.wav')}`] });
try {
  await context.route('https://meet.google.com/**', route => route.fulfill({ contentType: 'text/html',
    headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'nonce-call' 'strict-dynamic'; worker-src 'self'; frame-src 'self'; require-trusted-types-for 'script'" },
    body: '<!DOCTYPE html><iframe></iframe><script nonce="call">window.page=1</script>' }));
  const problems = [], requests = [];
  const call = async constraints => {
    const page = await context.newPage();
    page.on('console', message => ['warning', 'error'].includes(message.type()) && problems.push(message.text()));
    page.on('pageerror', error => problems.push(String(error.stack)));
    await page.goto('https://meet.google.com/abc-defg-hij');
    page.on('request', request => requests.push(request.url()));
    await page.evaluate(async constraints => {
      window.contexts = [];
      const Native = AudioContext;
      window.AudioContext = class extends Native { constructor(...args) { super(...args); contexts.push(this); } };
      window.media = await navigator.mediaDevices.getUserMedia(constraints);
      // The untouched microphone, from a frame the extension does not reach.
      const raw = await document.querySelector('iframe').contentWindow.navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      window.level = async (seconds, tracks = [media.getAudioTracks()[0], raw.getAudioTracks()[0]]) => Promise.all(tracks.map(async track => {
        const copy = track.clone(), reader = new MediaStreamTrackProcessor({ track: copy }).readable.getReader();
        let sum = 0, count = 0;
        for (const end = performance.now() + seconds * 1000; performance.now() < end;) {
          const { done, value } = await reader.read();
          if (done) break;
          const samples = new Float32Array(value.numberOfFrames);
          value.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
          value.close();
          for (const x of samples) sum += x * x;
          count += samples.length;
        }
        await reader.cancel();
        copy.stop();
        return Math.sqrt(sum / count);
      }));
    }, constraints);
    return page;
  };
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, cycle = loop.length / RATE;
  const popup = await context.newPage();
  await popup.goto('chrome://extensions');
  const id = await popup.evaluate(async () => (await chrome.developerPrivate.getExtensionsInfo())[0].id);
  await popup.goto(`chrome-extension://${id}/popup.html`);
  // A call that begins on Solo: only the microphone, until Unison is chosen on the call itself.
  const solo = await call({ audio });
  const [before, real] = await solo.evaluate(s => level(s), cycle);
  assert.ok(Math.abs(before / real - 1) < 0.06, `Solo sends only the microphone: ${(before / real).toFixed(3)}`);
  await solo.locator('[data-voice=unison]').click();
  await solo.waitForTimeout(300);
  const [joined, still] = await solo.evaluate(s => level(s), cycle * 2);
  assert.ok(joined > still * 1.12, `Unison joins a call already under way: ${(joined / still).toFixed(2)}`);
  // The person must not fall silent if the browser suspends the audio.
  const woken = await solo.evaluate(async () => { await contexts[0].suspend(); await new Promise(resolve => setTimeout(resolve, 500)); return contexts[0].state; });
  assert.equal(woken, 'running');
  await solo.close();

  const both = await call({ audio, video: true });
  assert.deepEqual(await both.evaluate(() => media.getTracks().map(track => track.kind).sort()), ['audio', 'video']);
  await both.close();
  const page = await call({ audio });
  assert.equal(await page.evaluate(() => contexts.length), 1);
  const [mixed, plain] = await page.evaluate(s => level(s), cycle * 2);
  assert.ok(mixed > plain * 1.12, `the companion is in the outgoing audio: ${(mixed / plain).toFixed(2)}`);
  await page.locator('[data-voice=predict]').click();
  await popup.locator('.lead input').waitFor();
  assert.equal(await popup.locator('.lead input').inputValue(), '20');
  await page.locator('.lead input').press('ArrowRight');
  await popup.locator('output').filter({ hasText: '25 ms' }).waitFor();
  const [predict, original] = await page.evaluate(s => level(s), cycle);
  assert.ok(predict > original * 1.12, 'Predict keeps the partner in the outgoing call');
  await page.locator('.listen').click();
  await page.locator('.listen[aria-pressed=true]').waitFor();
  await popup.locator('[data-voice=""]').click();
  await page.locator('.listen').waitFor({ state: 'hidden' });
  await page.waitForTimeout(300);
  const [off, same] = await page.evaluate(s => level(s), cycle);
  assert.ok(Math.abs(off / same - 1) < 0.06, `Solo mid-call leaves only the microphone: ${(off / same).toFixed(3)}`);
  await popup.locator('[data-voice=unison]').click();
  await page.locator('.listen[aria-pressed=false]').waitFor();
  await page.evaluate(() => { media.getAudioTracks()[0].enabled = false; });
  assert.equal((await page.evaluate(s => level(s), cycle))[0], 0, 'mute silences the companion too');
  const ended = await page.evaluate(async () => {
    const [track] = media.getAudioTracks(), copy = media.clone().getAudioTracks()[0];
    track.stop();
    await new Promise(resolve => setTimeout(resolve, 200));
    const during = [track.readyState, copy.readyState, contexts[0].state];
    copy.stop();
    await new Promise(resolve => setTimeout(resolve, 300));
    return [...during, contexts[0].state];
  });
  assert.deepEqual(ended, ['ended', 'live', 'running', 'closed']);
  assert.deepEqual(problems, []);
  assert.deepEqual(requests.filter(url => !url.startsWith('chrome-extension:')), [], 'no requests leave the page');
  if (process.env.SHOT) await popup.locator('body').screenshot({ path: process.env.SHOT });
  console.log('PASS', JSON.stringify({ unison: (mixed / plain).toFixed(2), solo: (off / same).toFixed(3)}));
} finally {
  await Promise.race([context.close(), new Promise(resolve => setTimeout(resolve, 3000))]);
}
process.exit(process.exitCode);
