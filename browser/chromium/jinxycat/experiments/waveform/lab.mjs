import { DELAYS, RATE } from './samples.mjs';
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
function compare({ actual, predicted }, delay) {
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
  const canvases = document.querySelectorAll('canvas');
  for (const [i, samples] of [actual, predicted].entries()) {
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
  const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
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
