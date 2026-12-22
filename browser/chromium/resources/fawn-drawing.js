import { mixVoice } from './fawn-voice.js';
// Ink lives in the same square world as the particles. Only a settled sketch updates the GPU targets.
const SETTLE_DELAY_MS = 600;
const GUIDE_FADE_MS = 1850;
const STROKE_WIDTH = 9;
const VOICE_CHOICE = 'fawn-voice';

export function createDrawingMode(view, { apply, schedule, isPaused, onModeChange }) {
  const element = id => document.getElementById(id);
  const pad = element('sketch'), ink = pad.getContext('2d');
  const move = element('move'), draw = element('draw'), undo = element('undo-sketch'), clear = element('clear-sketch');
  const edits = element('drawing-edits'), exports = element('canvas-settings');
  const restore = element('restore-fawn'), still = element('still'), video = element('video');
  const status = element('export-status');
  const committed = pad.cloneNode(false), committedInk = committed.getContext('2d');
  let strokes = [], committedStrokes = [], saved = null, editing = false, pointer = null;
  let settleTimer, fadeTimer, dirty = false, snapshot = false, recorder = null;
  const videoType = typeof MediaRecorder === 'undefined' ? '' :
    ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/mp4'].find(type => MediaRecorder.isTypeSupported(type));
  const canRecord = Boolean(videoType && view.captureStream);
  const soundType = typeof MediaRecorder === 'undefined' ? '' :
    ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/mp4'].find(type => MediaRecorder.isTypeSupported(type));
  const canVoice = Boolean(canRecord && soundType && navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== 'undefined');

  function updateControls() {
    document.body.classList.toggle('drawing', Boolean(saved));
    document.body.classList.toggle('drawing-input', editing);
    for (const [button, selected] of [[move, !editing], [draw, editing]]) {
      button.setAttribute('aria-pressed', String(selected));
    }
    edits.hidden = !editing;
    undo.disabled = !strokes.length;
    clear.disabled = !strokes.length && !saved;
    restore.hidden = editing || !saved;
  }
  function releasePointer() {
    const id = pointer;
    pointer = null;
    if (id !== null && view.hasPointerCapture(id)) view.releasePointerCapture(id);
  }
  function drawSegment(previous, next) {
    ink.lineWidth = STROKE_WIDTH;
    ink.lineCap = 'round';
    ink.fillStyle = ink.strokeStyle = '#fff';
    ink.beginPath();
    if (previous) {
      ink.moveTo(...previous);
      ink.lineTo(...next);
      ink.stroke();
    } else {
      ink.arc(...next, STROKE_WIDTH / 2, 0, Math.PI * 2);
      ink.fill();
    }
  }
  function hideGuide() {
    clearTimeout(fadeTimer);
    pad.hidden = true;
    pad.classList.remove('settled');
  }
  function showGuide() {
    clearTimeout(fadeTimer);
    pad.classList.remove('settled');
    pad.hidden = false;
  }
  function resumeGuide() {
    if (!saved || dirty || pad.hidden || pad.classList.contains('settled')) return;
    pad.classList.add('settled');
    fadeTimer = setTimeout(hideGuide, GUIDE_FADE_MS);
  }
  function redraw() {
    ink.clearRect(0, 0, pad.width, pad.height);
    for (const stroke of strokes) stroke.forEach((point, index) => drawSegment(stroke[index - 1], point));
  }
  function paint(event) {
    const [x, y] = FawnFormation.screenPoint(event, view);
    const next = [Math.min(pad.width, Math.max(0, x * pad.width)),
      Math.min(pad.height, Math.max(0, (1 - y) * pad.height))];
    const stroke = strokes.at(-1), previous = stroke.at(-1);
    if (previous && next[0] === previous[0] && next[1] === previous[1]) return;
    stroke.push(next);
    drawSegment(previous, next);
    dirty = true;
  }
  function commit() {
    clearTimeout(settleTimer);
    if (!dirty) return;
    dirty = false;
    committedStrokes = [...strokes];
    committedInk.clearRect(0, 0, committed.width, committed.height);
    if (strokes.length) committedInk.drawImage(pad, 0, 0);
    saved = strokes.length ? committed : null;
    if (!saved) hideGuide();
    else if (!isPaused()) resumeGuide();
    status.textContent = saved && video.disabled ? 'Animation recording is unavailable in this browser.' : '';
    updateControls();
    apply();
  }
  function setMode(next) {
    if (editing === next) return;
    releasePointer();
    if (!next) commit();
    editing = next;
    updateControls();
    onModeChange();
  }
  function restoreFawn() {
    releasePointer();
    strokes = [];
    redraw();
    dirty = true;
    commit();
  }
  view.addEventListener('pointerdown', event => {
    if (!editing || pointer !== null || event.button !== 0) return;
    exports.open = false;
    clearTimeout(settleTimer);
    pointer = event.pointerId;
    view.setPointerCapture(pointer);
    view.focus({ preventScroll: true });
    strokes.push([]);
    paint(event);
    showGuide();
    updateControls();
  });
  view.addEventListener('pointermove', event => {
    if (pointer !== event.pointerId) return;
    const points = event.getCoalescedEvents?.();
    for (const point of points?.length ? points : [event]) paint(point);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    view.addEventListener(type, event => {
      if (pointer !== event.pointerId) return;
      if (type === 'pointerup') paint(event);
      releasePointer();
      settleTimer = setTimeout(commit, SETTLE_DELAY_MS);
    });
  }
  view.addEventListener('keydown', event => {
    if (!editing || event.key !== 'Escape') return;
    event.preventDefault();
    releasePointer();
    strokes = [...committedStrokes];
    dirty = false;
    redraw();
    hideGuide();
    setMode(false);
  });
  move.onclick = () => setMode(false);
  draw.onclick = () => { exports.open = false; setMode(true); };
  undo.onclick = () => {
    releasePointer();
    strokes.pop();
    redraw();
    showGuide();
    dirty = true;
    commit();
  };
  clear.onclick = restore.onclick = restoreFawn;
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  still.onclick = () => {
    snapshot = true;
    still.disabled = true;
    schedule();
  };
  // Sound for the recording. The microphone is open only while one is being made.
  const voices = element('voices'), voiceButtons = [...voices.children];
  let voice = '', starting = null, mix = null;
  try { voice = localStorage.getItem(VOICE_CHOICE) ?? ''; } catch {}
  if (!canVoice || !voiceButtons.some(button => button.dataset.voice === voice)) voice = '';
  function showVoice() {
    voices.style.setProperty('--at', voiceButtons.findIndex(button => button.dataset.voice === voice));
    for (const button of voiceButtons) {
      const id = button.dataset.voice, busy = recorder || starting;
      button.setAttribute('aria-pressed', String(id === voice));
      // Solo and Unison change places mid-recording; a recording keeps or lacks its sound track throughout.
      button.disabled = !canRecord || (id && !canVoice) || Boolean(busy && (!mix || !id));
    }
  }
  for (const button of voiceButtons) button.onclick = () => {
    voice = button.dataset.voice;
    try { localStorage.setItem(VOICE_CHOICE, voice); } catch {}
    mix?.set(voice === 'unison');
    showVoice();
  };
  showVoice();
  async function openVoice(attempt) {
    // Made during the click, while the browser still lets sound start.
    const context = new AudioContext({ latencyHint: 'interactive' });
    let microphone;
    try {
      microphone = await navigator.mediaDevices.getUserMedia({ video: false,
        audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
      if (attempt !== starting) throw Error('Recording was stopped.');
      const [source] = microphone.getAudioTracks();
      const mixed = await mixVoice(context, source, new URL('./fawn-voice-worklet.js', import.meta.url).href, voice === 'unison');
      const close = mixed.close;
      return Object.assign(mixed, { close() { close(); source.stop(); } });
    } catch (error) {
      if (context.state !== 'closed') context.close();
      microphone?.getTracks().forEach(track => track.stop());
      if (error.name === 'NotAllowedError') throw Error('Microphone access is blocked.');
      if (error.name === 'NotFoundError') throw Error('No microphone was found.');
      throw error;
    }
  }
  function endRecording(stream) {
    stream?.getTracks().forEach(track => track.stop());
    mix?.close();
    recorder = starting = mix = null;
    video.textContent = 'Record';
    delete exports.dataset.recording;
    draw.disabled = restore.disabled = false;
    showVoice();
  }
  video.onclick = async () => {
    if (recorder || starting) { exports.open = false; stopRecording(); return; }
    if (isPaused()) { status.textContent = 'Resume the simulation to record motion.'; return; }
    setMode(false);
    exports.open = false;
    const attempt = starting = {};
    let stream;
    showVoice();
    try {
      if (voice) {
        const opened = await openVoice(attempt);
        if (attempt !== starting) { opened.close(); return; }
        mix = opened;
        mix.set(voice === 'unison');
      }
      stream = view.captureStream(30);
      if (mix) stream.addTrack(mix.track);
      const type = mix ? soundType : videoType;
      const session = new MediaRecorder(stream, { mimeType: type });
      const chunks = [];
      let failed = false;
      session.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      session.onerror = () => { failed = true; status.textContent = 'Recording failed.'; };
      session.onstop = () => {
        endRecording(stream);
        if (!failed && chunks.length) {
          download(new Blob(chunks, { type }), 'fawn-animation.' + (type.includes('mp4') ? 'mp4' : 'webm'));
          status.textContent = 'Animation exported.';
        } else status.textContent = 'No animation was captured.';
      };
      session.start();
      recorder = session;
      starting = null;
      video.textContent = 'Stop and save';
      exports.dataset.recording = '';
      draw.disabled = restore.disabled = true;
      showVoice();
      status.textContent = 'Recording';
    } catch (error) {
      if (attempt !== starting) return;
      endRecording(stream);
      status.textContent = 'Recording unavailable. ' + error.message;
    }
  };
  function stopRecording() {
    if (recorder?.state === 'recording') recorder.stop();
    else if (starting) { starting = null; showVoice(); }
  }
  function suspend() {
    clearTimeout(settleTimer);
    releasePointer();
    stopRecording();
  }
  function resume() {
    if (dirty) settleTimer = setTimeout(commit, SETTLE_DELAY_MS);
    else if (!isPaused()) resumeGuide();
  }
  function stop() {
    still.disabled = video.disabled = true;
    clearTimeout(settleTimer);
    hideGuide();
    releasePointer();
    stopRecording();
    mix?.close();
  }
  function afterDraw() {
    if (!snapshot) return;
    snapshot = false;
    const name = saved ? 'fawn-drawing.png' : 'fawn.png';
    view.toBlob(blob => {
      still.disabled = false;
      if (blob) download(blob, name);
      status.textContent = blob ? 'PNG exported.' : 'Frame capture failed.';
    }, 'image/png');
  }
  function enableExports() {
    still.disabled = false;
    video.disabled = !canRecord;
  }
  return { artwork: () => saved || document.querySelector('.brand-logo'), enableExports,
    active: () => Boolean(saved), editing: () => editing, resumeGuide, suspend, resume, stop, afterDraw };
}
