// Shared record-and-compare controller for Fawn Waveform Lab and Simulatte Jinxycat.
// Main "What it predicted" track is strictly the raw causal forecast (never post-hoc gated by
// later audio). Single-source stereo Web Audio playback switches tracks by gain (exact same moment,
// raw replay, zero added delay or time shift). Waveforms render once to offscreen bitmaps;
// animation ticks only blit the cached bitmap and move the playhead line.
import { BLOCK, DELAYS, PAST, RATE } from './samples.mjs';
import { timingReport } from './timing.mjs';

const WARM = Math.ceil(PAST / BLOCK) * BLOCK; // 65 ms predictor context warmup at 16 kHz

function isTrack(v) {
  return (ArrayBuffer.isView(v) && !(v instanceof DataView)) || Array.isArray(v);
}

function allFinite(track) {
  for (let i = 0; i < track.length; i++) {
    if (!Number.isFinite(track[i])) return false;
  }
  return true;
}

export function setAudioSession(type) {
  try {
    if (globalThis.navigator?.audioSession) globalThis.navigator.audioSession.type = type;
  } catch {}
}

export function friendlyMicError(error) {
  const name = error?.name ?? '';
  const msg = String(error?.message ?? error ?? '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /permission|denied|not allowed/i.test(msg)) {
    return 'The microphone was not allowed. Allow it in the browser\'s settings and try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || /not found|no .*device|requested device/i.test(msg)) {
    return 'No microphone was found. Connect a microphone and try again.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Another app is using the microphone. Close it and try again.';
  }
  return msg || 'Microphone access failed. Try again.';
}

export function encodeWavMono(samples, rate = RATE) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const tag = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  tag(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Number.isFinite(samples[i]) ? samples[i] : 0;
    view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(v * 32768))), true);
  }
  return bytes;
}

export function computeCompareScore(actual, predicted, rawPresent, fullPredicted) {
  const totalCount = isTrack(rawPresent) ? rawPresent.length : 0;
  if (
    !isTrack(actual) || !isTrack(predicted) || !isTrack(rawPresent) || !isTrack(fullPredicted) ||
    actual.length !== predicted.length ||
    fullPredicted.length !== rawPresent.length ||
    rawPresent.length < actual.length ||
    rawPresent.length === 0
  ) {
    return { ok: false, reason: 'invalid', presentCount: 0, totalCount };
  }
  if (!allFinite(predicted) || !allFinite(fullPredicted) || !allFinite(actual)) {
    return { ok: false, reason: 'non_finite', presentCount: 0, totalCount };
  }
  let presentCount = 0;
  for (let i = 0; i < rawPresent.length; i++) {
    if (rawPresent[i] === 1) presentCount++;
  }
  if (presentCount === 0) return { ok: false, reason: 'no_forecast', presentCount, totalCount };
  if (presentCount * 2 < totalCount) return { ok: false, reason: 'insufficient_coverage', presentCount, totalCount };
  if (actual.length === 0) return { ok: false, reason: 'invalid', presentCount, totalCount };
  let error = 0;
  let energy = 0;
  for (let i = 0; i < actual.length; i++) {
    energy += actual[i] ** 2;
    error += (actual[i] - predicted[i]) ** 2;
  }
  if (!Number.isFinite(error) || !Number.isFinite(energy)) {
    return { ok: false, reason: 'non_finite', presentCount, totalCount };
  }
  return { ok: true, error, energy, delta: energy > 0 ? 100 * (error / energy - 1) : 0, presentCount, totalCount };
}

export function formatSummarySentence(ms, hasTake) {
  return hasTake
    ? `This recording predicted a short piece of sound ${ms} ms ahead while you spoke. At 100 ms or more, this version does no better than silence.`
    : `Predicts a short piece of sound ${ms} ms ahead while you speak. At 100 ms or more, this version does no better than silence.`;
}

function measureCanvasSize(canvas) {
  const dpr = Math.min(3, Math.max(1, globalThis.devicePixelRatio || 1));
  const rect = canvas.getBoundingClientRect?.();
  const cssW = rect && rect.width > 0 ? rect.width : (canvas.clientWidth || 600);
  const cssH = rect && rect.height > 0 ? rect.height : (canvas.clientHeight || 84);
  return {
    w: Math.max(1, Math.round(cssW * dpr)),
    h: Math.max(1, Math.round(cssH * dpr)),
    dpr,
  };
}

// Render the static waveform layer ONCE per take or resize into a target canvas (offscreen cache).
export function renderWaveformBase(targetCanvas, samples, peak, { color, presentMask = null, w, h, dpr }) {
  if (targetCanvas.width !== w || targetCanvas.height !== h) {
    targetCanvas.width = w;
    targetCanvas.height = h;
  }
  const ctx = targetCanvas.getContext('2d');
  const mid = h / 2;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = '#f5f5f7';
  ctx.fillRect(0, 0, w, h);

  const step = samples.length / w;
  const noneCol = presentMask ? new Uint8Array(w) : null;

  if (presentMask) {
    for (let x = 0; x < w; x++) {
      const s0 = Math.floor(x * step);
      const s1 = Math.max(s0 + 1, Math.floor((x + 1) * step));
      let activeCount = 0;
      for (let i = s0; i < s1 && i < presentMask.length; i++) {
        if (presentMask[i] === 1) activeCount++;
      }
      if (activeCount * 2 < (s1 - s0)) noneCol[x] = 1;
    }

    const hatchStep = Math.max(6, Math.round(10 * dpr));
    const fontPx = Math.round(12 * dpr);
    const padX = Math.round(8 * dpr);
    const pillH = Math.round(20 * dpr);
    let x = 0;
    while (x < w) {
      if (!noneCol[x]) { x++; continue; }
      const x0 = x;
      while (x < w && noneCol[x]) x++;
      const spanW = x - x0;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, 0, spanW, h);
      ctx.clip();
      ctx.fillStyle = '#e5e7ed';
      ctx.fillRect(x0, 0, spanW, h);
      ctx.strokeStyle = 'rgba(85, 92, 108, 0.28)';
      ctx.lineWidth = Math.max(1, Math.round(dpr));
      for (let d = x0 - h; d < x + h; d += hatchStep) {
        ctx.beginPath();
        ctx.moveTo(d, h);
        ctx.lineTo(d + h, 0);
        ctx.stroke();
      }
      ctx.font = `600 ${fontPx}px system-ui, sans-serif`;
      const label = 'no prediction';
      const tw = ctx.measureText(label).width;
      if (spanW >= tw + padX * 3) {
        const px = x0 + spanW / 2;
        ctx.fillStyle = 'rgba(245, 246, 249, 0.94)';
        ctx.fillRect(px - tw / 2 - padX, mid - pillH / 2, tw + padX * 2, pillH);
        ctx.fillStyle = '#3f4450';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, px, mid);
      }
      ctx.restore();
    }
  }

  ctx.fillStyle = '#d9dce3';
  ctx.fillRect(0, mid - 0.5, w, Math.max(1, Math.round(dpr * 0.5)));

  const padY = Math.round(4 * dpr);
  const minBar = Math.max(1, Math.round(1.5 * dpr));
  ctx.fillStyle = color;
  for (let x = 0; x < w; x++) {
    if (noneCol && noneCol[x]) continue;
    const s0 = Math.floor(x * step);
    const s1 = Math.max(s0 + 1, Math.floor((x + 1) * step));
    let min = 0;
    let max = 0;
    let drew = false;
    for (let i = s0; i < s1 && i < samples.length; i++) {
      if (presentMask && presentMask[i] !== 1) continue;
      const v = samples[i];
      if (!drew) { min = max = v; drew = true; }
      else {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    if (!drew) continue;
    const amp = mid - padY;
    const yTop = mid - (max / peak) * amp;
    const yBot = mid - (min / peak) * amp;
    const barH = Math.max(minBar, yBot - yTop);
    ctx.fillRect(x, barH === minBar ? mid - minBar / 2 : yTop, 1, barH);
  }
}

// Fast per-frame blit: copies cached waveform bitmap and draws ONLY the playhead line.
export function blitPlayheadFrame(visibleCanvas, cacheCanvas, playRatio, dpr) {
  const w = cacheCanvas.width;
  const h = cacheCanvas.height;
  if (visibleCanvas.width !== w || visibleCanvas.height !== h) {
    visibleCanvas.width = w;
    visibleCanvas.height = h;
  }
  const ctx = visibleCanvas.getContext('2d');
  ctx.drawImage(cacheCanvas, 0, 0);
  const lineW = Math.max(2, Math.round(2 * dpr));
  const clamped = Math.max(0, Math.min(1, playRatio));
  const px = Math.max(lineW / 2, Math.min(w - lineW / 2, clamped * w));
  ctx.fillStyle = '#c91d2e';
  ctx.fillRect(px - lineW / 2, 0, lineW, h);
}

// Single-source stereo Web Audio player (matching duet.mjs playback()):
// channel 0 = What you said, channel 1 = What it predicted (raw causal forecast).
// Resets navigator.audioSession.type to "auto" on pause, end, and dispose so microphone
// capture in other modes is never blocked on iPhone.
export class DualTrackPlayer {
  constructor(actual, predicted, rate = RATE, { onEnded = null } = {}) {
    if (actual.length !== predicted.length) throw RangeError('Tracks must have identical sample count');
    this.actual = actual;
    this.predicted = predicted;
    this.rate = rate;
    this.duration = actual.length / rate;
    this.onEnded = onEnded;
    this.track = 'actual';
    this.volume = 1;
    this.playing = false;
    this.offsetSec = 0;
    this.startedAt = 0;
    this.ctx = null;
    this.source = null;
    this.gains = null;
    this.master = null;
  }

  currentTime() {
    if (!this.playing || !this.ctx) return this.offsetSec;
    return Math.max(0, Math.min(this.duration, this.offsetSec + Math.max(0, this.ctx.currentTime - this.startedAt)));
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master) this.master.gain.value = this.volume;
  }

  _applyGains(fadeSec = 0.01) {
    if (!this.gains || !this.ctx) return;
    const target = this.track === 'predicted' ? [0, 1] : [1, 0];
    const now = this.ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const p = this.gains[i];
      if (!fadeSec) {
        p.value = target[i];
      } else {
        p.cancelScheduledValues(now);
        p.setValueAtTime(p.value, now);
        p.linearRampToValueAtTime(target[i], now + fadeSec);
      }
    }
  }

  _stopSource() {
    const src = this.source;
    this.source = null;
    this.gains = null;
    if (src) {
      src.onended = null;
      try { src.stop(); } catch {}
      try { src.disconnect(); } catch {}
    }
  }

  select(nextTrack, fadeSec = 0.01) {
    if (nextTrack !== 'actual' && nextTrack !== 'predicted') return;
    this.track = nextTrack;
    this._applyGains(fadeSec);
  }

  play(fromSec = null) {
    if (this.duration <= 0) return;
    setAudioSession('playback');
    const startOffset = fromSec === null
      ? (this.offsetSec >= this.duration - 0.01 ? 0 : this.offsetSec)
      : Math.max(0, Math.min(this.duration, fromSec));
    this._stopSource();
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});

    const buffer = this.ctx.createBuffer(2, this.actual.length, this.rate);
    buffer.copyToChannel(this.actual, 0);
    buffer.copyToChannel(this.predicted, 1);

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const split = this.ctx.createChannelSplitter(2);
    const master = this.ctx.createGain();
    master.gain.value = this.volume;
    master.connect(this.ctx.destination);
    source.connect(split);

    const gains = [0, 1].map((ch) => {
      const g = this.ctx.createGain();
      split.connect(g, ch, 0);
      g.connect(master);
      return g.gain;
    });

    this.source = source;
    this.gains = gains;
    this.master = master;
    this.offsetSec = startOffset;
    this.startedAt = this.ctx.currentTime;
    this.playing = true;
    this._applyGains(0);

    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      this.gains = null;
      this.playing = false;
      this.offsetSec = this.duration;
      setAudioSession('auto');
      this.onEnded?.();
    };
    source.start(0, startOffset);
  }

  pause() {
    if (!this.playing) return;
    this.offsetSec = this.currentTime();
    this.playing = false;
    this._stopSource();
    setAudioSession('auto');
  }

  seek(sec) {
    const clamped = Math.max(0, Math.min(this.duration, sec));
    if (this.playing) {
      this.play(clamped);
    } else {
      this.offsetSec = clamped;
    }
  }

  dispose() {
    this.playing = false;
    this._stopSource();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    setAudioSession('auto');
  }
}

export function triggerWavDownload(bytes, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function mountCompare(els, options = {}) {
  const {
    record,
    lead,
    summary,
    status,
    timerEl = null,
    review,
    playBtn,
    scrub,
    saveSaidBtn = null,
    savePredBtn = null,
    saidCanvas,
    predCanvas,
    radios,
    audioActual = null,
    audioPredicted = null,
    audioGated = null,
    scoreEl = null,
    stopsEl = null,
    latencyEl = null,
  } = els;
  const weightsUrl = options.weightsUrl ?? './samples.json';
  const workletUrl = options.workletUrl ?? './capture.mjs';
  const defaultDelay = options.defaultDelay ?? 10;
  const maxSeconds = options.maxSeconds ?? 30;
  const onRecordingChange = options.onRecordingChange ?? null;

  if (lead && lead.options.length === 0) {
    for (const ms of DELAYS) lead.add(new Option(ms + ' ms', ms, false, ms === defaultDelay));
  }

  const audioNodes = [audioActual, audioPredicted, audioGated].filter(Boolean);
  const saidCache = document.createElement('canvas');
  const predCache = document.createElement('canvas');
  let cacheKey = '';
  let cacheDpr = 1;

  let weights = null;
  let session = null;
  let take = null;
  let player = null;
  let activeTrack = 'actual';
  let rafId = 0;
  let lastShownSec = -1;

  function selectedLead() {
    return lead ? Number(lead.value) : defaultDelay;
  }

  function updateSummary() {
    if (!summary) return;
    const ms = take ? take.delay : (session ? session.delay : selectedLead());
    summary.textContent = formatSummarySentence(ms, !!take);
  }

  function setTimerText(wholeSec) {
    if (!timerEl) return;
    if (wholeSec === null) {
      timerEl.hidden = true;
      timerEl.textContent = '';
      lastShownSec = -1;
      return;
    }
    if (wholeSec === lastShownSec) return;
    lastShownSec = wholeSec;
    timerEl.hidden = false;
    timerEl.textContent = `${wholeSec} / ${maxSeconds} s`;
  }

  function stopAnim() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function syncAudioPositions(sec) {
    for (const a of [audioActual, audioPredicted]) {
      if (a && a.readyState >= 1) a.currentTime = sec;
    }
  }

  function updatePlayButton() {
    playBtn.textContent = player?.playing ? 'Pause' : 'Play';
  }

  function ensureBaseRendered(force = false) {
    if (!take) return;
    const s = measureCanvasSize(saidCanvas);
    const p = measureCanvasSize(predCanvas);
    const nextKey = `${take.id}:${s.w}x${s.h}:${p.w}x${p.h}:${s.dpr}`;
    if (!force && nextKey === cacheKey) return;
    cacheKey = nextKey;
    cacheDpr = s.dpr;
    renderWaveformBase(saidCache, take.fullActual, take.peak, {
      color: '#101010',
      w: s.w,
      h: s.h,
      dpr: s.dpr,
    });
    renderWaveformBase(predCache, take.fullPredicted, take.peak, {
      color: '#1554d5',
      presentMask: take.rawPresent,
      w: p.w,
      h: p.h,
      dpr: p.dpr,
    });
  }

  function drawFrame() {
    if (!take || !player) return;
    ensureBaseRendered(false);
    const pos = player.currentTime();
    const ratio = take.duration > 0 ? pos / take.duration : 0;
    blitPlayheadFrame(saidCanvas, saidCache, ratio, cacheDpr);
    blitPlayheadFrame(predCanvas, predCache, ratio, cacheDpr);
    scrub.value = String(Math.round(ratio * 1000));
    review.dataset.position = pos.toFixed(4);
    review.dataset.track = activeTrack;
    if (!player.playing) syncAudioPositions(pos);
  }

  function redrawAll() {
    if (!take || !player) return;
    ensureBaseRendered(true);
    drawFrame();
  }

  function tick() {
    if (!take || !player?.playing) {
      stopAnim();
      updatePlayButton();
      return;
    }
    const pos = player.currentTime();
    syncAudioPositions(pos);
    drawFrame();
    rafId = requestAnimationFrame(tick);
  }

  function startAnim() {
    stopAnim();
    rafId = requestAnimationFrame(tick);
  }

  function seekTo(sec) {
    if (!take || !player) return;
    player.seek(sec);
    syncAudioPositions(player.currentTime());
    drawFrame();
  }

  function switchTrack(next) {
    if (next !== 'actual' && next !== 'predicted') return;
    activeTrack = next;
    if (player) {
      const pos = player.currentTime();
      player.select(next, 0.01);
      syncAudioPositions(pos);
      drawFrame();
    }
    updatePlayButton();
  }

  if (lead) lead.onchange = updateSummary;
  updateSummary();

  for (const radio of radios) {
    radio.onchange = () => { if (radio.checked) switchTrack(radio.value); };
  }

  playBtn.onclick = () => {
    if (!take || !player) return;
    if (audioGated && !audioGated.paused) audioGated.pause();
    if (player.playing) {
      player.pause();
      stopAnim();
      syncAudioPositions(player.currentTime());
      updatePlayButton();
      drawFrame();
    } else {
      player.select(activeTrack, 0);
      player.play();
      updatePlayButton();
      drawFrame();
      startAnim();
    }
  };

  scrub.oninput = () => {
    if (!take || !player) return;
    seekTo((Number(scrub.value) / 1000) * take.duration);
  };

  for (const canvas of [saidCanvas, predCanvas]) {
    canvas.onclick = (ev) => {
      if (!take || !player) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      seekTo(ratio * take.duration);
    };
  }

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => { if (take && !review.hidden) drawFrame(); });
    ro.observe(saidCanvas);
    ro.observe(predCanvas);
  }
  window.addEventListener('resize', () => { if (take && !review.hidden) drawFrame(); });

  if (audioGated) {
    audioGated.onplay = () => {
      if (player?.playing) {
        player.pause();
        stopAnim();
        updatePlayButton();
        drawFrame();
      }
    };
  }

  for (const a of [audioActual, audioPredicted]) {
    if (!a) continue;
    a.onloadedmetadata = () => {
      if (player && player.currentTime() > 0) a.currentTime = player.currentTime();
    };
  }

  let takeSeq = 0;

  function clearCanvas(canvas) {
    const ctx = canvas?.getContext?.('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width || 1, canvas.height || 1);
  }

  function clear() {
    stopAnim();
    if (player) {
      player.dispose();
      player = null;
    }
    for (const a of audioNodes) {
      a.pause();
      if (a.src) URL.revokeObjectURL(a.src);
      a.removeAttribute('src');
      a.load();
    }
    clearCanvas(saidCanvas);
    clearCanvas(predCanvas);
    take = null;
    cacheKey = '';
    activeTrack = 'actual';
    if (radios[0]) radios[0].checked = true;
    if (playBtn) playBtn.disabled = true;
    if (scrub) { scrub.value = '0'; scrub.disabled = true; }
    if (saveSaidBtn) saveSaidBtn.disabled = true;
    if (savePredBtn) savePredBtn.disabled = true;
    if (scoreEl) scoreEl.textContent = '';
    if (stopsEl) stopsEl.textContent = '';
    review.hidden = true;
    delete review.dataset.samples;
    delete review.dataset.delay;
    delete review.dataset.position;
    delete review.dataset.track;
    updateSummary();
    updatePlayButton();
  }

  function failTake(message) {
    clear();
    status.textContent = message;
  }

  function showTake(data, delay) {
    let nextPlayer = null;
    const pendingUrls = [];
    try {
      if (!data || !Number.isFinite(delay) || delay < 0) return failTake('This take could not be compared. Try again.');
      const { actual, predicted, rawPresent } = data;
      const fullActual = 'fullActual' in data ? data.fullActual : actual;
      const fullPredicted = 'fullPredicted' in data ? data.fullPredicted : predicted;
      const fullGated = 'fullGated' in data ? data.fullGated : data.gated;
      const hasScoredGated = data.gated !== undefined;
      const stops = data.stops ?? 0;

      if (
        !isTrack(actual) || !isTrack(predicted) ||
        !isTrack(fullActual) || !isTrack(fullPredicted) || !isTrack(fullGated) || !isTrack(rawPresent) ||
        (hasScoredGated && (!isTrack(data.gated) || data.gated.length !== actual.length)) ||
        actual.length !== predicted.length ||
        fullActual.length !== fullPredicted.length ||
        fullActual.length !== fullGated.length ||
        fullActual.length !== rawPresent.length ||
        fullActual.length < actual.length ||
        !Number.isFinite(stops) || stops < 0
      ) {
        return failTake('This take could not be compared. Try again.');
      }

      if (
        !allFinite(predicted) || !allFinite(fullPredicted) ||
        !allFinite(fullGated) || (hasScoredGated && !allFinite(data.gated))
      ) {
        return failTake('The forecast for this take was damaged, so it cannot be compared. Try again.');
      }
      if (!allFinite(actual) || !allFinite(fullActual)) {
        return failTake('This take could not be compared. Try again.');
      }

      const expectedFirst = WARM + Math.round((delay * RATE) / 1000);
      const totalCount = rawPresent.length;
      let presentCount = 0;
      let presentAfterStartup = 0;
      for (let i = 0; i < totalCount; i++) {
        if (rawPresent[i] === 1) {
          presentCount++;
          if (i >= expectedFirst) presentAfterStartup++;
        }
      }
      if (presentCount === 0) {
        return failTake(totalCount >= expectedFirst + RATE / 4
          ? 'No forecast was made for this take. Try again.'
          : 'Try a longer take.');
      }
      const postStartup = Math.max(0, totalCount - expectedFirst);
      const normalStart = (totalCount - actual.length <= expectedFirst) &&
        (postStartup === 0 || presentAfterStartup * 2 >= postStartup);
      if (actual.length < RATE / 4 && normalStart) return failTake('Try a longer take.');

      const scored = computeCompareScore(actual, predicted, rawPresent, fullPredicted);
      if (!scored.ok) {
        if (scored.reason === 'non_finite') {
          return failTake('The forecast for this take was damaged, so it cannot be compared. Try again.');
        }
        if (scored.reason === 'insufficient_coverage') {
          const startupExplains = postStartup * 2 < totalCount &&
            (postStartup === 0 || presentAfterStartup * 2 >= postStartup);
          return failTake(startupExplains
            ? 'Most of this take had no forecast. Try a longer take.'
            : 'Most of this take had no forecast. Try again.');
        }
        return failTake('This take could not be compared. Try again.');
      }
      if (actual.length < RATE / 4) return failTake('Try a longer take.');

      const { energy, delta } = scored;
      if (energy < actual.length * 1e-9) return failTake('No clear microphone signal. Try again.');

      let peak = 1e-4;
      for (let i = 0; i < fullActual.length; i++) {
        peak = Math.max(peak, Math.abs(fullActual[i]), Math.abs(fullPredicted[i]));
      }
      const saidWav = encodeWavMono(fullActual, RATE);
      const predWav = encodeWavMono(fullPredicted, RATE);
      const gatedWav = encodeWavMono(fullGated, RATE);
      nextPlayer = new DualTrackPlayer(fullActual, fullPredicted, RATE, {
        onEnded: () => {
          stopAnim();
          syncAudioPositions(take ? take.duration : 0);
          updatePlayButton();
          drawFrame();
        },
      });
      const makeUrl = (wav) => {
        const u = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
        pendingUrls.push(u);
        return u;
      };
      const saidUrl = audioActual ? makeUrl(saidWav) : '';
      const predUrl = audioPredicted ? makeUrl(predWav) : '';
      const gatedUrl = audioGated ? makeUrl(gatedWav) : '';

      clear();
      if (scoreEl) {
        scoreEl.textContent = delay + ' ms · Mean squared error ' +
          (Math.abs(delta) < 0.05 ? 'within 0.05% of silence' : Math.abs(delta).toFixed(1) + '% ' + (delta < 0 ? 'below' : 'above') + ' silence');
      }
      if (stopsEl) stopsEl.textContent = stops + ' simulated stops · Raw forecast scored before muting.';
      if (audioActual) { audioActual.src = saidUrl; audioActual.volume = 1; }
      if (audioPredicted) { audioPredicted.src = predUrl; audioPredicted.volume = 1; }
      if (audioGated) { audioGated.src = gatedUrl; audioGated.volume = 1; }
      pendingUrls.length = 0;

      take = { id: ++takeSeq, fullActual, fullPredicted, fullGated, rawPresent, peak, duration: fullActual.length / RATE, delay, saidWav, predWav };
      player = nextPlayer;
      nextPlayer = null;
      review.dataset.samples = String(fullActual.length);
      review.dataset.delay = String(delay);
      if (playBtn) playBtn.disabled = false;
      if (scrub) scrub.disabled = false;
      if (saveSaidBtn) saveSaidBtn.disabled = false;
      if (savePredBtn) savePredBtn.disabled = false;
      review.hidden = false;
      updateSummary();
      redrawAll();
      updatePlayButton();
      status.textContent = data.reachedCap ? `Stopped at ${data.maxSeconds ?? maxSeconds} seconds.` : 'Microphone off.';
    } catch {
      if (nextPlayer) { try { nextPlayer.dispose(); } catch {} }
      for (const u of pendingUrls) { try { URL.revokeObjectURL(u); } catch {} }
      failTake('This take could not be compared. Try again.');
    }
  }

  if (saveSaidBtn) {
    saveSaidBtn.onclick = () => {
      if (!take) return;
      triggerWavDownload(take.saidWav, `jinxycat-what-you-said-${take.delay}ms.wav`);
    };
  }
  if (savePredBtn) {
    savePredBtn.onclick = () => {
      if (!take) return;
      triggerWavDownload(take.predWav, `jinxycat-what-it-predicted-${take.delay}ms.wav`);
    };
  }

  function close(message) {
    const current = session;
    session = null;
    if (current) {
      clearTimeout(current.timer);
      current.context.onstatechange = null;
      current.stream?.getTracks().forEach((track) => track.stop());
      current.node?.disconnect();
      current.mute?.disconnect();
      current.context.close().catch(() => {});
    }
    setAudioSession('auto');
    setTimerText(null);
    status.textContent = message;
    if (lead) lead.disabled = false;
    record.disabled = !weights;
    record.classList.remove('active');
    record.textContent = 'Record';
    onRecordingChange?.(false);
    updateSummary();
  }

  function leaveMode() {
    if (session) close('Microphone off.');
    if (player?.playing) {
      player.pause();
      stopAnim();
      updatePlayButton();
    }
    if (audioGated && !audioGated.paused) audioGated.pause();
    setAudioSession('auto');
  }

  async function start() {
    clear();
    setAudioSession('play-and-record');
    const delay = selectedLead();
    onRecordingChange?.(true);
    record.disabled = true;
    if (lead) lead.disabled = true;
    status.textContent = 'Waiting for microphone…';

    const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AudioCtx || !navigator.mediaDevices?.getUserMedia) {
      close('This browser does not support local microphone recording.');
      return;
    }

    let context;
    try {
      context = new AudioCtx({ sampleRate: 48000, latencyHint: 'interactive' });
    } catch {
      close('This browser refused the 48 kHz audio rate needed for this test.');
      return;
    }

    if (context.sampleRate !== 48000 && context.sampleRate !== RATE) {
      const got = context.sampleRate;
      context.close().catch(() => {});
      close(`This browser opened audio at ${got} Hz instead of 48 kHz, which this test cannot record cleanly.`);
      return;
    }

    if (latencyEl) {
      try {
        latencyEl.textContent = context.sampleRate === 48000
          ? '48 kHz → 16 kHz · ' + timingReport(context)
          : '16 kHz direct · No measured loopback. Net lead unverified.';
      } catch (err) {
        latencyEl.textContent = err.message;
      }
    }

    const current = session = { context, delay };
    updateSummary();

    context.onstatechange = () => {
      if (session !== current) return;
      if (current.recording && (context.state === 'interrupted' || context.state === 'suspended')) {
        close('Recording stopped because audio was interrupted or the screen locked.');
      }
    };

    try {
      await context.resume();
      if (!context.audioWorklet) throw Error('This browser cannot run the local audio processor.');
      await context.audioWorklet.addModule(workletUrl);
    } catch (error) {
      if (session === current) close(error.message || 'Unable to start audio capture.');
      return;
    }
    if (session !== current) return;

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, noiseSuppression: false, echoCancellation: false, autoGainControl: false },
    }).catch((error) => {
      if (session === current) close(friendlyMicError(error));
    });
    if (!stream) return;
    if (session !== current) { stream.getTracks().forEach((track) => track.stop()); return; }

    current.stream = stream;
    stream.getAudioTracks()[0].onended = () => { if (session === current) close('Microphone disconnected.'); };

    const node = current.node = new AudioWorkletNode(context, 'forecast-capture', {
      processorOptions: { weights, delay, seconds: maxSeconds },
    });
    const mute = current.mute = context.createGain();
    mute.gain.value = 0; // Defense-in-depth: never emit forecast sound while recording.
    node.onprocessorerror = () => { if (session === current) close('The recording had a gap, so it was discarded. Try again.'); };
    node.port.onmessage = ({ data }) => {
      if (session !== current || !data) return;
      if (data.error) {
        const plain = /discontinuity/i.test(data.error)
          ? 'The recording had a gap, so it was discarded. Try again.'
          : data.error;
        return close(plain);
      }
      if (typeof data.seconds === 'number') { setTimerText(Math.floor(data.seconds)); return; }
      close('Microphone off.');
      showTake(data, delay);
    };

    context.createMediaStreamSource(stream).connect(node).connect(mute).connect(context.destination);
    current.recording = true;
    current.timer = setTimeout(() => { if (session === current) close('Capture timed out.'); }, (maxSeconds + 4) * 1000);
    record.disabled = false;
    record.classList.add('active');
    record.textContent = 'Stop';
    status.textContent = 'Recording…';
    setTimerText(0);
  }

  record.onclick = () => {
    if (session) { record.disabled = true; session.node.port.postMessage('stop'); }
    else start().catch((error) => close(friendlyMicError(error)));
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && session) close('Recording stopped when this tab was hidden.');
  });
  window.addEventListener('pagehide', () => { close('Microphone off.'); clear(); });

  record.disabled = true;
  clear();

  const ready = fetch(weightsUrl)
    .then((res) => { if (!res.ok) throw Error('load failed'); return res.json(); })
    .then((loaded) => {
      weights = loaded;
      close(`Microphone off. Up to ${maxSeconds} seconds.`);
      return true;
    })
    .catch(() => {
      record.disabled = true;
      clear();
      status.textContent = 'Unable to load the waveform model.';
      return false;
    });

  return {
    ready,
    clear,
    close,
    leaveMode,
    redrawAll,
    drawFrame,
    getPlayer: () => player,
    getTake: () => take,
    isRecording: () => !!session,
  };
}
