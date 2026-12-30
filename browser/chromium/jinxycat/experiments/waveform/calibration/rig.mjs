// Page side of the wired calibration rig. Saves logs for check.mjs, never audio.
import { buildRawAudioConstraints, validateRawTrackSettings } from './raw_constraints.mjs';
import { MAX_EXTRA_WAIT_MS } from './rig-worklet.mjs';

const RATE = 48000;
const TIMESTAMP_MS = 50;
const MARGIN_S = 0.3;          // keep timestamps this far either side of the signal
const SIGNAL_SHARE = 0.1;      // input above a tenth of its loudest level is the signal

const run = document.querySelector('#run'), wired = document.querySelector('#wired');
const status = document.querySelector('#status'), log = document.querySelector('#log');
const files = document.querySelector('#files'), checks = document.querySelector('#checks');
let session = null;

const elapsed = frame => ((frame - session.firstFrame) / RATE).toFixed(3) + ' s';

function sampleTimestamp(current) {
  const { contextTime, performanceTime } = current.context.getOutputTimestamp();
  const last = current.timestamps.at(-1);
  if (!(contextTime > (last?.contextTime ?? 0)) || !(performanceTime > (last?.performanceTime ?? 0))) return;
  const { baseLatency, outputLatency } = current.context;
  current.timestamps.push({ contextTime, performanceTime, baseLatency, outputLatency });
}

// Clock drift is judged over the whole list, so keep only the part around the signal.
function aroundSignal(timestamps, levels) {
  const loudest = Math.max(0, ...levels.map(l => l.peak));
  const heard = levels.filter(l => loudest > 0 && l.peak >= loudest * SIGNAL_SHARE);
  if (!heard.length) return [];
  const from = heard[0].frame / RATE - MARGIN_S, to = heard.at(-1).frame / RATE + MARGIN_S;
  return timestamps.filter(t => t.contextTime >= from && t.contextTime <= to);
}

function offer(name, value) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }));
  link.download = name;
  link.textContent = 'Save ' + name;
  files.append(link);
}

function clearFiles() {
  for (const link of files.children) URL.revokeObjectURL(link.href);
  files.replaceChildren();
}

function finish(message, keep) {
  const current = session;
  session = null;
  if (current) {
    clearInterval(current.timer);
    current.stream?.getTracks().forEach(track => track.stop());
    current.node?.disconnect();
    current.context.close().catch(() => {});
    if (keep) {
      const { check, settings, events, levels, timestamps, startedAt } = current;
      offer('settings.json', settings);
      if (check === 'chirps') offer('ts.json', aroundSignal(timestamps, levels));
      else offer('run.json', { schema: 'jinxycat.calibration-run/v1', route: check, sampleRate: RATE, startedAt, browser: navigator.userAgent, events });
    }
  }
  status.textContent = message;
  run.textContent = 'Start';
  checks.disabled = wired.disabled = false;
  run.disabled = !wired.checked;
}

function onEvent(current, data) {
  if (session !== current) return;
  if (data.type === 'error') return finish(data.message, false);
  if (data.type === 'level') { current.firstFrame ??= data.frame; current.levels.push(data); return; }
  current.events.push(data);
  current.firstFrame ??= data.frame;
  log.textContent += `${elapsed(data.frame)}  ${data.type}${data.reason ? ': ' + data.reason : ''}\n`;
  // The explicit route goes through the page, as a person's off button would.
  if (data.type === 'cue' && current.check === 'off') current.node.port.postMessage('off');
}

async function start() {
  clearFiles();
  log.textContent = '';
  run.disabled = checks.disabled = wired.disabled = true;
  status.textContent = 'Opening the audio input…';
  const check = document.querySelector('[name=check]:checked').value;
  const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
  const current = session = { check, context, events: [], levels: [], timestamps: [], firstFrame: null, startedAt: new Date().toISOString() };
  await context.resume();
  await context.audioWorklet.addModule('./rig-worklet.mjs');
  const stream = await navigator.mediaDevices.getUserMedia(buildRawAudioConstraints());
  if (session !== current) { stream.getTracks().forEach(track => track.stop()); return; }
  current.stream = stream;
  const [track] = stream.getAudioTracks();
  track.onended = () => { if (session === current) finish('The input was disconnected.', false); };
  current.settings = track.getSettings();
  const checked = validateRawTrackSettings(current.settings, { audioContextSampleRate: context.sampleRate });
  if (!checked.ok) return finish('This input is processed or has the wrong rate: ' + checked.errors.join('; '), false);
  const node = current.node = new AudioWorkletNode(context, 'calibration-rig', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
    processorOptions: check === 'chirps' ? { mode: 'chirps' } : { mode: 'stop', route: check, extraWaitMs: Math.random() * MAX_EXTRA_WAIT_MS },
  });
  node.onprocessorerror = () => { if (session === current) finish('Audio processing failed.', false); };
  node.port.onmessage = ({ data }) => onEvent(current, data);
  context.createMediaStreamSource(stream).connect(node).connect(context.destination);
  current.timer = setInterval(() => sampleTimestamp(current), TIMESTAMP_MS);
  run.textContent = 'Finish';
  run.disabled = false;
  status.textContent = 'Running. Start the recorder, play the file, then press Finish.';
}

wired.onchange = () => { run.disabled = !wired.checked; };
run.onclick = () => {
  if (session) finish('Input off. Save the files below next to your recording.', true);
  else start().catch(error => finish(error.message, false));
};
document.addEventListener('visibilitychange', () => { if (document.hidden && session) finish('Stopped because you left this tab.', false); });
window.addEventListener('pagehide', () => finish('Input off.', false));
