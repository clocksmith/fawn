import { DELAYS, RATE } from './samples.mjs';
import { timingReport, loopback } from './timing.mjs';
import { encodeSolo } from '../stereo.mjs';

const record = document.querySelector('#record'), lead = document.querySelector('#lead');
const status = document.querySelector('#status'), review = document.querySelector('#review');
const players = [...document.querySelectorAll('audio')];
let weights, session;
for (const ms of DELAYS) lead.add(new Option(ms + ' ms', ms, false, ms === 10));
for (const player of players) {
  player.onplay = () => players.forEach(other => { if (player !== other) other.pause(); });
}
function clear() {
  for (const player of players) {
    player.pause();
    if (player.src) URL.revokeObjectURL(player.src);
    player.removeAttribute('src');
    player.load();
  }
  review.hidden = true;
}
function plot(canvas, samples, peak) {
  const ctx = canvas.getContext('2d'), mid = canvas.height / 2;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = getComputedStyle(canvas.parentElement).color;
  for (let x = 0; x < canvas.width; x++) {
    const step = samples.length / canvas.width;
    let min = 0, max = 0;
    for (let i = Math.floor(x * step); i < Math.floor((x + 1) * step); i++) {
      min = Math.min(min, samples[i]); max = Math.max(max, samples[i]);
    }
    ctx.fillRect(x, mid - max / peak * mid, 1, Math.max(1, (max - min) / peak * mid));
  }
}
function compare({ actual, predicted, gated, stops }, delay) {
  if (actual.length < RATE / 4) { status.textContent = 'Try a longer take.'; return; }
  let error = 0, energy = 0, peak = 0;
  for (let i = 0; i < actual.length; i++) {
    energy += actual[i] ** 2;
    error += (actual[i] - predicted[i]) ** 2;
    peak = Math.max(peak, Math.abs(actual[i]), Math.abs(predicted[i]));
  }
  if (energy < actual.length * 1e-9) { status.textContent = 'No clear microphone signal. Try again.'; return; }
  const delta = 100 * (error / energy - 1);
  document.querySelector('#score').textContent = delay + ' ms · Mean squared error ' +
    (Math.abs(delta) < 0.05 ? 'within 0.05% of silence' : Math.abs(delta).toFixed(1) + '% ' + (delta < 0 ? 'below' : 'above') + ' silence');
  document.querySelector('#stops').textContent = stops + ' simulated stops · Raw forecast scored before muting.';
  const canvases = document.querySelectorAll('canvas');
  for (const [i, samples] of [actual, predicted, gated].entries()) {
    plot(canvases[i], samples, peak);
    const bytes = encodeSolo(samples, RATE);
    players[i].src = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  }
  status.textContent = (actual.length / RATE).toFixed(2) + ' seconds compared. Microphone off.';
  review.hidden = false;
}
function close(message) {
  const current = session;
  session = null;
  if (current) {
    clearTimeout(current.timer);
    current.stream?.getTracks().forEach(track => track.stop());
    current.node?.disconnect();
    current.context.close().catch(() => {});
  }
  status.textContent = message;
  lead.disabled = false;
  record.disabled = !weights;
  record.classList.remove('active');
  record.textContent = 'Record a test';
}
async function start() {
  clear();
  const delay = Number(lead.value);
  record.disabled = lead.disabled = true;
  status.textContent = 'Waiting for microphone access…';
  let context;
  try {
    context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    document.querySelector('#latency').textContent = '48 kHz → 16 kHz · ' + timingReport(context);
  } catch (error) {
    context?.close().catch(() => {});
    close(error.message);
    return;
  }
  const current = session = { context };
  try {
    await context.resume();
    await context.audioWorklet.addModule('./capture.mjs');
  } catch (error) {
    if (session === current) close(error.message);
    return;
  }
  if (session !== current) return;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: false,
    echoCancellation: false, autoGainControl: false } }).catch(error => {
    if (session === current) close(error.message);
  });
  if (!stream) return;
  if (session !== current) { stream.getTracks().forEach(track => track.stop()); return; }
  current.stream = stream;
  stream.getAudioTracks()[0].onended = () => { if (session === current) close('Microphone disconnected.'); };
  const node = current.node = new AudioWorkletNode(context, 'forecast-capture', { processorOptions: { weights, delay } });
  node.onprocessorerror = () => { if (session === current) close('Audio processing failed.'); };
  node.port.onmessage = ({ data }) => {
    if (session !== current) return;
    if (data.error) return close(data.error);
    if (data.actual) { close('Microphone off.'); compare(data, delay); }
    else status.textContent = 'Recording · ' + data.seconds.toFixed(1) + ' / 8 s';
  };
  context.createMediaStreamSource(stream).connect(node).connect(context.destination);
  current.timer = setTimeout(() => { if (session === current) close('Capture timed out.'); }, 12000);
  record.disabled = false;
  record.classList.add('active');
  record.textContent = 'Stop and compare';
  status.textContent = 'Recording · Speak freely.';
}
record.onclick = () => {
  if (session) { record.disabled = true; session.node.port.postMessage('stop'); }
  else start().catch(error => close(error.message));
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden && session) close('Recording cancelled when you left this tab.');
});
window.addEventListener('pagehide', () => { close('Microphone off.'); clear(); });
try {
  weights = await (await fetch('./samples.json')).json();
  close('Microphone off. Start a test when ready.');
} catch {
  status.textContent = 'Unable to load the waveform model.';
}

// Optional offline calibration only. No tone is played and no device is opened.
const calibration = document.querySelector('#calibration');
calibration.onchange = async () => {
  const file = calibration.files[0];
  if (!file) return;
  const label = document.querySelector('#path');
  label.textContent = 'Checking return signal…';
  try {
    if (file.size > 8 * 1024 * 1024) throw Error('Choose a short stereo recording under 8 MB.');
    const offline = new OfflineAudioContext(2, 1, 48000);
    const track = await offline.decodeAudioData(await file.arrayBuffer());
    if (track.numberOfChannels !== 2) throw Error('Use stereo with reference left and return right.');
    const ms = loopback(track.getChannelData(0), track.getChannelData(1));
    label.textContent = 'Recorded loopback ' + ms.toFixed(2) + ' ms · ' + timingReport(offline,ms).split(' · ').at(-1);
    label.classList.toggle('warning', ms > 45);
  } catch (error) {
    label.textContent = error.message;
    label.classList.add('warning');
  }
};
