// Fullscreen cycle: one device, one canvas, one visible-time clock, resident GPU handoffs.
import { CYCLE_POLICY, createCycleClock } from './fawn-cycle-clock.js';
import { GPU_POLICY, createCycleGpu } from './fawn-cycle-gpu.js';
import { createCameraMode } from './fawn-camera.js';
import { createDrawingMode } from './fawn-drawing.js';
import { createDreamvisionMode } from './fawn-dreamvision.js';
import { SCENES, SCENE_ORDER } from './fawn-scenes.js';
import { createCycleInteraction } from './fawn-cycle-interaction.js';
import { PARCEL_POLICY } from './fawn-parcels.js';
const HOST_POLICY = Object.freeze({ version: 3, maxDpr: 2, mobileDpr: 1.5, metricS: 0.5, graphSamples: 60, framesInFlight: 2, idleMs: 4000, returnS: 5, openingS: 2.5,
  slowMs: 17.6, busyMs: 12, slowSamples: 20, settleSamples: 8, breakMs: 250, targetMs: 14, scaleSteps: Object.freeze([0.6, 0.9]), minScale: 0.75, helped: 0.95 });
const canvas = document.querySelector('#view');
const status = document.querySelector('#status');
const failure = document.querySelector('#failure');
const countSelect = document.querySelector('#count-select');
const stepsSelect = document.querySelector('#steps-select');
const formationSelect = document.querySelector('#formation-select');
const motion = document.querySelector('#motion');
const restart = document.querySelector('#restart');
const forceSelect = document.querySelector('#force-select');
const sceneLabel = document.querySelector('#effect');
const sceneSelect = document.querySelector('#drawing-scene');
const cameraButton = document.querySelector('#camera');
const effects = document.querySelector('#effects'), effectButtons = [...effects.children];
const controls = [...effectButtons, document.querySelector('#move'), document.querySelector('#draw'),
  sceneSelect, countSelect, stepsSelect, formationSelect, forceSelect, motion, restart];
const graph = document.querySelector('#fps-graph'),
  graphContext = graph.getContext('2d');
const clock = createCycleClock(),
  formation = FawnFormation.transition(CYCLE_POLICY.formation);
let logoEnabled = FawnFormation.configure(formationSelect);
const mobile = matchMedia('(max-width: 768px), (pointer: coarse)').matches;
FawnFormation.configureWorkload(
  countSelect,
  stepsSelect,
  'cycle',
  mobile,
);
let device, context, gpu, format;
let configured = false,
  refreshPending = false;
let running = false,
  paused = matchMedia('(prefers-reduced-motion: reduce)').matches;
let raf = 0,
  lastTime = 0,
  time = 0,
  inFlight = 0,
  shape = 0;
// The page follows the GPU: one that misses frames gives up camera rate, then pixels, then solver steps.
let scaleLimit = mobile ? HOST_POLICY.mobileDpr : HOST_POLICY.maxDpr, firstFrameMs = 0, fewerSteps = false, sharper = null, pixelsHelp = true;
// A device that needed fewer pixels last time starts a little above what it settled on.
const SCALE_CHOICE = 'fawn-scale';
try { scaleLimit = Math.min(scaleLimit, Math.max(HOST_POLICY.minScale, Number(localStorage.getItem(SCALE_CHOICE)) * 1.15 || scaleLimit)); } catch {}
let waitTotal = 0, waits = 0, governedFrom = 0, governedAt = 0, slowWindows = 0;
function govern(waitMs, now) {
  // A pause or a hidden tab is not a slow frame.
  if (now - governedAt > HOST_POLICY.breakMs) waits = waitTotal = slowWindows = 0;
  governedAt = now;
  // The first frames after a change include its own setup.
  if (++waits <= HOST_POLICY.settleSamples) { governedFrom = now; return; }
  waitTotal += waitMs;
  const count = waits - HOST_POLICY.settleSamples;
  if (count < HOST_POLICY.slowSamples) return;
  const wait = waitTotal / count, interval = (now - governedFrom) / count;
  const current = Math.min(devicePixelRatio, scaleLimit);
  waits = waitTotal = 0;
  // Late frames with a quick GPU are the display's own rate or another tab's work.
  if (interval < HOST_POLICY.slowMs || wait < HOST_POLICY.busyMs) { slowWindows = 0; return; }
  // One stall is not a slow GPU; act when it lasts.
  if (++slowWindows < 2) return;
  slowWindows = 0;
  if (camera.yieldTime()) return;
  // Fewer pixels that did not help the same scene mean something else is slow: put them back.
  const { effect, transitioning } = clock.state(), scene = `${effect} ${transitioning}`;
  if (sharper?.scene === scene && interval > sharper.interval * HOST_POLICY.helped) {
    pixelsHelp = false;
    keepScale(sharper.scale);
  }
  sharper = null;
  if (pixelsHelp && current > HOST_POLICY.minScale) {
    const [most, least] = HOST_POLICY.scaleSteps, step = Math.sqrt(HOST_POLICY.targetMs / interval);
    sharper = { scale: current, interval, scene };
    keepScale(Math.max(HOST_POLICY.minScale, current * Math.min(least, Math.max(most, step))));
  } else fewerSteps = true;
}
function keepScale(scale) {
  scaleLimit = scale;
  try { localStorage.setItem(SCALE_CHOICE, scale.toFixed(2)); } catch {}
}
const solverSteps = () => Math.max(1, Number(stepsSelect.value) / (fewerSteps ? 2 : 1));
let sampleTime = 0,
  samples = 0,
  lastCompletion = 0,
  generation = 0;
const interaction = createCycleInteraction(canvas, {
  schedule, isPaused: () => paused, weights: () => clock.state().weights,
  isEnabled: () => !drawing.editing(),
});
const { pointer, burst } = interaction;
let formationBeforeDrawing;
const drawing = createDrawingMode(canvas, {
  onModeChange() {
    if (drawing.editing()) camera.stop();
    interaction.clear();
    showScene(clock.state());
    schedule();
  },
  apply() {
    const brandedOption = formationSelect.querySelector('option[value="branded"]');
    if (drawing.active()) {
      formationBeforeDrawing ??= formationSelect.value;
      brandedOption.textContent = 'Drawing';
      formationSelect.value = 'branded';
    } else {
      brandedOption.textContent = 'Branded';
      formationSelect.value = formationBeforeDrawing ?? 'branded';
      formationBeforeDrawing = undefined;
    }
    logoEnabled = formationSelect.value === 'branded';
    interaction.clear();
    formation.retarget(drawing.active());
    gpu.retarget();
    schedule();
  },
  schedule,
  isPaused: () => paused,
  onRecord: () => openCamera(),
});
const dreamvision = createDreamvisionMode();
const exportStatus = document.querySelector('#export-status');
let returnAge = null;
const camera = createCameraMode({
  grid: PARCEL_POLICY.targetGrid,
  extent: () => FawnFormation.viewport(canvas),
  apply({ targets, raster, area }, arrived) {
    returnAge = null;
    if (arrived) interaction.scatter();
    gpu?.setTargets(targets, raster, area);
  },
  lose() { gpu?.retarget(); gpu?.easeReturn(1); returnAge = 0; },
  onChange(state) {
    cameraButton.dataset.state = state;
    cameraButton.setAttribute('aria-pressed', String(state !== 'off'));
    if (state === 'starting') exportStatus.textContent = '';
    wake();
    schedule();
  },
  onError(message) { exportStatus.textContent = message; },
});
// The browser remembers the permission for this site; the page only remembers a Stop.
const CAMERA_CHOICE = 'fawn-camera';
function cameraChoice(value) {
  try {
    if (value) localStorage.setItem(CAMERA_CHOICE, value);
    return localStorage.getItem(CAMERA_CHOICE);
  } catch { return value ?? null; }
}
async function openCamera() {
  if (!running || paused || document.hidden || !camera.supported() || cameraChoice() === 'off'
    || drawing.active() || drawing.editing() || dreamvision.active()) return;
  await camera.start(device, { quiet: true });
  if (camera.state() === 'on') played = true;
}
cameraButton.addEventListener('click', () => {
  if (camera.state() !== 'off') { cameraChoice('off'); camera.stop(); return; }
  document.querySelector('#move').click();
  if (paused) toggleMotion();
  played = true;
  camera.start(device).then(() => { if (camera.state() === 'on') cameraChoice('on'); });
});
// The controls leave once someone is playing, and return with any movement or key.
let played = false, idleTimer = 0;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const busy = !played || !running || paused || drawing.editing() || dreamvision.active()
      || document.body.classList.contains('using-audio')
      || document.querySelector('.chrome details[open]') || document.querySelector('.chrome :focus-visible');
    if (busy) wake();
    else document.body.classList.add('idle');
  }, HOST_POLICY.idleMs);
}
for (const type of ['pointermove', 'pointerdown', 'keydown', 'focusin']) addEventListener(type, wake, { passive: true });
canvas.addEventListener('pointerdown', () => { played = true; });
const fps = [];
function updateControls() {
  status.textContent = paused ? 'Paused' : 'WebGPU active';
  motion.textContent = paused ? 'Resume' : 'Pause';
  document.querySelector('#load').textContent =
    `${(Math.ceil(Math.sqrt(Number(countSelect.value))) ** 2).toLocaleString()} cells / ${Number(countSelect.value).toLocaleString()} particles · ${stepsSelect.value} steps`;
}
// The marker travels with the material, so the switcher always shows where it is.
function showEffect(weights) {
  effects.style.setProperty('--at', SCENE_ORDER.reduce((at, id, index) => at + weights[id] * index, 0).toFixed(4));
  for (const button of effectButtons)
    button.setAttribute('aria-pressed', String(weights[button.dataset.effect] > 0.5));
}
for (const button of effectButtons) button.addEventListener('click', () => {
  if (paused) toggleMotion();
  played = true;
  sceneSelect.value = button.dataset.effect;
  sceneSelect.dispatchEvent(new Event('change'));
});
function showScene({ effect, next, transitioning, blend, weights }) {
  showEffect(weights);
  const scene = SCENES[effect], incoming = SCENES[next];
  // Choosing the scene being left turns the change around, so name it in the direction it moves.
  const reversing = transitioning && sceneSelect.value === effect;
  const title = !transitioning ? scene.label
    : reversing ? `${incoming.label} → ${scene.label}` : `${scene.label} → ${incoming.label}`;
  const gesture = drawing.editing() ? 'Draw on the canvas. Pause between strokes to let the particles settle'
    : transitioning && blend >= 0.5 ? incoming.gesture : scene.gesture;
  const label = `${title}. ${gesture}.`;
  if (sceneLabel.textContent !== title) sceneLabel.textContent = title;
  if (canvas.getAttribute('aria-label') !== label) canvas.setAttribute('aria-label', label);
}
function resize() {
  const side = Math.max(canvas.clientWidth, canvas.clientHeight, 1);
  const scale = Math.min(
    device.limits.maxTextureDimension2D / side,
    devicePixelRatio,
    scaleLimit,
  );
  const width = Math.max(1, Math.round(canvas.clientWidth * scale));
  const height = Math.max(1, Math.round(canvas.clientHeight * scale));
  if (configured && canvas.width === width && canvas.height === height) return;
  canvas.width = width;
  canvas.height = height;
  context.configure({ device, format, alphaMode: 'opaque' });
  configured = true;
  if (gpu) {
    gpu.resize();
  }
}
function reset() {
  returnAge = null;
  generation++;
  clock.reset();
  formation.reset(logoEnabled, true);
  shape = Number(logoEnabled);
  time = 0;
  interaction.clear();
  if (gpu) {
    gpu.destroy();
    gpu = null;
  }
  gpu = createCycleGpu(device, canvas, format, Number(countSelect.value), drawing.artwork, logoEnabled);
  updateControls();
  lastTime = 0;
  lastCompletion = 0;
  samples = 0;
  sampleTime = 0;
  fps.length = 0;
  showScene(clock.state());
  schedule();
}
function meter(now) {
  if (lastCompletion) {
    sampleTime += (now - lastCompletion) / 1000;
    samples++;
  }
  lastCompletion = now;
  if (sampleTime < HOST_POLICY.metricS) return;
  const value = samples / sampleTime;
  document.querySelector('#frame').textContent =
    `${Math.round(value)} fps · ${canvas.width} × ${canvas.height} · first frame ${(firstFrameMs / 1000).toFixed(1)} s`;
  fps.push(value);
  if (fps.length > HOST_POLICY.graphSamples) fps.shift();
  samples = 0;
  sampleTime = 0;
  paintMeter();
}
function paintMeter() {
  if (!graph.clientWidth) return;
  const dpr = Math.min(devicePixelRatio, HOST_POLICY.maxDpr);
  graph.width = Math.round(graph.clientWidth * dpr);
  graph.height = Math.round(graph.clientHeight * dpr);
  graphContext.clearRect(0, 0, graph.width, graph.height);
  graphContext.strokeStyle = '#ffffff80';
  graphContext.lineWidth = dpr;
  graphContext.beginPath();
  const ceiling = Math.max(60, ...fps);
  fps.forEach((v, i) => {
    const x = (i / (HOST_POLICY.graphSamples - 1)) * graph.width,
      y = graph.height * (1 - v / ceiling);
    if (i) graphContext.lineTo(x, y);
    else graphContext.moveTo(x, y);
  });
  graphContext.stroke();
}
document.querySelector('#canvas-settings').addEventListener('toggle', paintMeter);
function schedule(refresh = true) {
  if (!running || document.hidden || dreamvision.active()) return;
  if (inFlight >= HOST_POLICY.framesInFlight) {
    if (refresh) refreshPending = true;
    return;
  }
  if (!raf) raf = requestAnimationFrame(frame);
}
async function frame(now) {
  raf = 0;
  if (!running || document.hidden || dreamvision.active()) return;
  const currentGeneration = generation;
  refreshPending = false;
  inFlight++;
  try {
    resize();
    const dt = paused || !lastTime ? 0 :
      Math.min(CYCLE_POLICY.maxDtS, Math.max(0, (now - lastTime) / 1000));
    lastTime = now;
    const cycle = clock.advance(dt, sceneSelect.value);
    const { weights } = cycle;
    const interacting = interaction.advance(dt, weights);
    if (cycle.completed) formation.retarget(drawing.active());
    shape = formation.advance(
      dt, logoEnabled || camera.visible(), cycle.transitioning, interacting, cycle.blend, camera.visible(),
    );
    if (!paused && time > HOST_POLICY.openingS) camera.tick(now, cycle.transitioning);
    if (returnAge !== null) {
      returnAge += dt;
      const progress = Math.min(1, returnAge / HOST_POLICY.returnS);
      gpu.easeReturn(1 - progress ** 3);
      if (progress === 1) returnAge = null;
    }
    time += dt;
    gpu.uniforms(dt, time, shape, pointer, solverSteps(), weights, burst, Number(forceSelect.value), camera.motion(),
      cycle.transitioning ? SCENE_ORDER.indexOf(cycle.next) : -1);
    const encoder = device.createCommandEncoder({ label: 'Fawn cycle frame' });
    if (cycle.started) gpu.prepareScene(encoder, cycle.next);
    if (dt > 0) {
      gpu.simulate(encoder, cycle.effect, solverSteps());
      if (cycle.transitioning) gpu.simulate(encoder, cycle.next, solverSteps());
    }
    if (dt > 0) gpu.advanceParcels(encoder);
    gpu.draw(encoder, context.getCurrentTexture().createView(), weights, time, cycle.elapsedS, shape);
    device.queue.submit([encoder.finish()]);
    drawing.afterDraw();
    interaction.consume();
    showScene(cycle);
    const submitted = performance.now();
    const completion = device.queue.onSubmittedWorkDone();
    // Queue order keeps each simulation update before its draw. Allow the next
    // refresh to be requested without building an unbounded GPU backlog.
    if (!paused) schedule(false);
    await completion;
    if (!running || currentGeneration !== generation) return;
    if (dt > 0 && !firstFrameMs) firstFrameMs = performance.now();
    if (!paused) { const done = performance.now(); govern(done - submitted, done); meter(done); }
  } catch (error) {
    fail(error);
  } finally {
    inFlight--;
    if (!paused || refreshPending) schedule();
  }
}
function fail(error) {
  running = false;
  generation++;
  cancelAnimationFrame(raf);
  raf = 0;
  status.textContent = 'Unavailable';
  failure.hidden = false;
  failure.textContent = error.message || String(error);
  for (const control of [...controls, cameraButton]) control.disabled = true;
  camera.destroy();
  drawing.stop();
  gpu?.destroy();
  gpu = null;
  context?.unconfigure();
  device?.destroy();
}
function toggleMotion() {
  paused = !paused;
  generation++;
  lastTime = 0;
  lastCompletion = 0;
  sampleTime = 0;
  samples = 0;
  document.querySelector('#frame').textContent = paused ? 'Paused' : '— fps';
  updateControls();
  if (paused) {
    interaction.clear();
    cancelAnimationFrame(raf);
    raf = 0;
  } else {
    drawing.resumeGuide();
    schedule();
  }
}
motion.addEventListener('click', toggleMotion);
restart.addEventListener('click', () => reset());
countSelect.addEventListener('change', () => reset());
stepsSelect.addEventListener('change', () => {
  updateControls();
  schedule();
});
forceSelect.addEventListener('change', schedule);
sceneSelect.addEventListener('change', () => {
  if (sceneSelect.value === 'dreamvision') {
    if (dreamvision.active()) return;
    generation++;
    cancelAnimationFrame(raf);
    raf = 0;
    interaction.clear();
    camera.stop();
    drawing.suspend();
    dreamvision.enter();
    sceneLabel.textContent = 'DreamVision';
    document.querySelector('#frame').textContent = '— fps';
    return;
  }
  if (dreamvision.active()) {
    dreamvision.leave();
    lastTime = lastCompletion = samples = sampleTime = 0;
    drawing.resume();
    showScene(clock.state());
    document.querySelector('#frame').textContent = paused ? 'Paused' : '— fps';
  }
  schedule();
});
formationSelect.addEventListener('change', () => {
  logoEnabled = formationSelect.value === 'branded';
  formation.retarget(drawing.active());
  schedule();
});
let reopenCamera = false;
document.addEventListener('visibilitychange', () => {
  generation++;
  lastTime = 0;
  lastCompletion = 0;
  interaction.clear();
  if (document.hidden) {
    cancelAnimationFrame(raf);
    raf = 0;
    reopenCamera = camera.state() !== 'off';
    camera.stop();
    drawing.hide();
  } else {
    schedule();
    if (reopenCamera) openCamera();
    reopenCamera = false;
  }
});
canvas.addEventListener('keydown', (event) => {
  if (event.code === 'Space') {
    event.preventDefault();
    toggleMotion();
  } else if (event.key.toLowerCase() === 'r') {
    event.preventDefault();
    reset();
  }
});
addEventListener('blur', () => {
  interaction.clear();
  schedule();
});
addEventListener('resize', () => schedule());
new ResizeObserver(() => schedule()).observe(canvas);
// A page restored from the back-forward cache has no device left to draw with.
addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
addEventListener('pagehide', () => {
  camera.destroy();
  dreamvision.leave();
  drawing.stop();
  running = false;
  generation++;
  cancelAnimationFrame(raf);
  gpu?.destroy();
  device?.destroy();
});
(async () => {
  try {
    if (!navigator.gpu) throw new Error('WebGPU is unavailable in this browser.');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter is available.');
    device = await adapter.requestDevice();
    device.lost.then((info) => {
      if (running) fail(new Error(`GPU connection lost: ${info.message || info.reason}`));
    });
    device.addEventListener('uncapturederror', (event) => {
      if (running) fail(event.error);
    });
    format = navigator.gpu.getPreferredCanvasFormat();
    context = canvas.getContext('webgpu');
    if (!context) throw new Error('WebGPU canvas is unavailable.');
    FawnFormation.limitCount(
      countSelect,
      Math.min(
        GPU_POLICY.maxCount,
        Math.floor(
          Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize) /
            GPU_POLICY.parcelBytes,
        ),
      ),
    );
    document.querySelector('#adapter').textContent =
      [adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' · ') ||
      'WebGPU connected';
    for (const control of controls) control.disabled = false;
    cameraButton.hidden = !camera.supported();
    cameraButton.disabled = false;
    drawing.enableExports();
    resize();
    running = true;
    reset();
    if (new URLSearchParams(location.search).get('scene') === 'dreamvision') {
      sceneSelect.value = 'dreamvision';
      sceneSelect.dispatchEvent(new Event('change'));
    }
    openCamera();
  } catch (error) {
    fail(error);
  }
})();
