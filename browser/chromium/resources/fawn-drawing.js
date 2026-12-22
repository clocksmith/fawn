import { createMicrophone } from './fawn-voice.js';
// Ink lives in the same square world as the particles. Only a settled sketch updates the GPU targets.
const SETTLE_DELAY_MS = 600;
const GUIDE_FADE_MS = 1850;
const STROKE_WIDTH = 9;
// Not 'fawn-voice': turning the microphone off used to store Silent there.
const VOICE_CHOICE = 'fawn-voice-mode';

export function createDrawingMode(view, { apply, schedule, isPaused, onModeChange, onRecord }) {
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
  const canVoice = Boolean(navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== 'undefined');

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
  const voices = element('voices'), voiceButtons = [...voices.children];
  const mic = element('mic'), listen = element('listen');
  let voice = 'unison', lastVoice = voice, monitoring = true, starting = null, ready = false;
  const microphone = createMicrophone(() => {
    status.textContent = recorder ? 'The microphone stopped. Still recording.' : 'The microphone stopped.';
    showVoice();
  });
  try { voice = localStorage.getItem(VOICE_CHOICE) ?? voice; } catch {}
  if (!canVoice || !voiceButtons.some(button => button.dataset.voice === voice)) voice = '';
  if (voice) lastVoice = voice;

  function showVoice() {
    const active = Boolean(microphone.current());
    const waiting = Boolean(starting && voice);
    const taking = Boolean(recorder || starting?.record);
    const fixed = Boolean(recorder && !active);
    mic.disabled = !ready || !canVoice || fixed;
    mic.dataset.state = waiting ? 'starting' : active ? 'on' : 'off';
    mic.setAttribute('aria-pressed', String(active));
    mic.title = waiting ? 'Cancel microphone' : active ? 'Turn off microphone' : 'Turn on microphone';
    listen.disabled = !active || voice !== 'unison';
    listen.setAttribute('aria-pressed', String(!listen.disabled && monitoring));
    listen.title = monitoring && !listen.disabled ? 'Mute live playback' : 'Hear Unison live · Headphones recommended';
    voices.style.setProperty('--at', voiceButtons.findIndex(button => button.dataset.voice === voice));
    for (const button of voiceButtons) {
      const id = button.dataset.voice;
      button.setAttribute('aria-pressed', String(id === voice));
      button.disabled = !ready || !canVoice || waiting || fixed;
    }
    video.disabled = !ready || !canRecord || Boolean(starting && !starting.record);
    video.textContent = recorder ? 'Stop and save' : taking ? 'Cancel' : 'Record';
    video.toggleAttribute('data-recording', taking);
    document.body.classList.toggle('using-audio', active || waiting || taking);
  }
  function routeVoice() {
    const mix = microphone.current();
    mix?.set(voice === 'unison');
    mix?.listen(voice === 'unison' && monitoring);
    showVoice();
  }
  function selectVoice(id) {
    voice = id;
    if (voice) lastVoice = voice;
    if (!voice) {
      starting = null;
      microphone.close();
      status.textContent = recorder ? 'Mic off. Still recording.' : '';
    } else if (!microphone.current()) {
      start(false);
      return;
    } else if (!recorder) status.textContent = '';
    routeVoice();
  }
  for (const button of voiceButtons) button.onclick = () => {
    try { localStorage.setItem(VOICE_CHOICE, button.dataset.voice); } catch {}
    selectVoice(button.dataset.voice);
  };
  // The microphone button lasts for this visit; only the mode switch is remembered.
  mic.onclick = () => selectVoice(starting || microphone.current() ? '' : lastVoice);
  listen.onclick = () => { monitoring = !monitoring; routeVoice(); };
  showVoice();

  function endRecording(stream, borrowed) {
    stream?.getTracks().forEach(track => track.stop());
    if (!borrowed) microphone.close();
    recorder = starting = null;
    draw.disabled = restore.disabled = !ready;
    showVoice();
  }
  async function start(record) {
    exports.open = false;
    const borrowed = Boolean(microphone.current());
    const attempt = starting = { record };
    let stream, silence = '';
    status.textContent = '';
    showVoice();
    // Camera and microphone permission are independent. Preview never opens the camera.
    if (record) onRecord?.();
    try {
      if (voice && !borrowed) {
        try { await microphone.open(voice === 'unison'); }
        catch (error) { silence = error.message; }
        if (attempt !== starting) return;
        if (document.hidden) { hide(); return; }
      }
      if (!record) {
        starting = null;
        status.textContent = silence;
        routeVoice();
        return;
      }
      const mix = microphone.current();
      if (mix && !soundType) silence = 'This browser cannot record audio.';
      stream = view.captureStream(30);
      // Stopping the recorder must not stop a microphone opened for live play.
      if (mix && soundType) stream.addTrack(mix.track.clone());
      const type = mix && soundType ? soundType : videoType;
      const session = new MediaRecorder(stream, { mimeType: type });
      const chunks = [];
      let failed = false;
      session.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      session.onerror = () => { failed = true; status.textContent = 'Recording failed.'; };
      session.onstop = () => {
        endRecording(stream, borrowed);
        if (!failed && chunks.length) {
          download(new Blob(chunks, { type }), 'fawn-animation.' + (type.includes('mp4') ? 'mp4' : 'webm'));
          status.textContent = silence ? 'Animation exported without sound.' : 'Animation exported.';
        } else status.textContent = 'No animation was captured.';
      };
      session.start();
      recorder = session;
      starting = null;
      draw.disabled = restore.disabled = true;
      routeVoice();
      status.textContent = silence ? `Recording without sound. ${silence}` : 'Recording';
    } catch (error) {
      if (attempt !== starting) return;
      endRecording(stream, borrowed);
      status.textContent = 'Recording unavailable. ' + error.message;
    }
  }
  video.onclick = () => {
    if (recorder || starting) { stopRecording(); return; }
    if (isPaused()) { status.textContent = 'Resume the simulation to record motion.'; return; }
    setMode(false);
    start(true);
  };
  function stopRecording() {
    if (recorder?.state === 'recording') recorder.stop();
    else if (starting) {
      starting = null;
      microphone.close();
      showVoice();
    }
  }
  function hide() {
    stopRecording();
    microphone.close();
    showVoice();
  }
  function suspend() {
    clearTimeout(settleTimer);
    releasePointer();
    hide();
  }
  function resume() {
    if (dirty) settleTimer = setTimeout(commit, SETTLE_DELAY_MS);
    else if (!isPaused()) resumeGuide();
  }
  function stop() {
    ready = false;
    still.disabled = true;
    clearTimeout(settleTimer);
    hideGuide();
    releasePointer();
    hide();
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
    ready = true;
    showVoice();
  }
  return { artwork: () => saved || document.querySelector('.brand-logo'), enableExports,
    active: () => Boolean(saved), editing: () => editing, resumeGuide, suspend, resume, hide, stop, afterDraw };
}
