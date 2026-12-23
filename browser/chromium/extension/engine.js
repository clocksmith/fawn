// The page's material without the page. see() takes a camera frame whenever one comes; draw() makes
// a picture whenever one is wanted, from the last person found. Neither waits for the other.
import '../resources/fawn-formation.js';
import { CYCLE_POLICY, createCycleClock } from '../resources/fawn-cycle-clock.js';
import { createCycleGpu } from '../resources/fawn-cycle-gpu.js';
import { createCycleInteraction } from '../resources/fawn-cycle-interaction.js';
import { INPUT_SIZE, createPersonModel } from '../resources/fawn-person.js';
import { createPortrait } from '../resources/fawn-portrait.js';
import { PARCEL_POLICY } from '../resources/fawn-parcels.js';
import { SCENE_ORDER } from '../resources/fawn-scenes.js';
import person from '../resources/fawn-person.bin';
import logoPaths from 'fawn-logo';
const ENGINE_POLICY = Object.freeze({ maxSide: 1280, count: 65536, steps: 4, lostS: 0.7, arrivalS: 3, returnS: 5, maxQueued: 2,
  // The same limits as the page's camera mode.
  motionHoldS: 0.08, motionGapS: 0.25, sliceMs: 5, maxSlices: 6 });

function createLogo() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', logoPaths.viewBox);
  for (const d of logoPaths.paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
export async function createEngine(sourceWidth, sourceHeight, effect, onLost) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw Error('WebGPU is unavailable.');
  const device = await adapter.requestDevice();
  let alive = true;
  device.lost.then(() => { if (alive) { alive = false; onLost(); } });
  const canvas = document.createElement('canvas');
  let size = '', extent = [1, 1];
  // The canvas never joins the page, so it states its own layout size.
  Object.defineProperties(canvas, { clientWidth: { get: () => canvas.width }, clientHeight: { get: () => canvas.height } });
  function measure(sourceWidth, sourceHeight) {
    const wanted = `${sourceWidth}x${sourceHeight}`;
    if (wanted === size) return false;
    size = wanted;
    const scale = Math.min(1, ENGINE_POLICY.maxSide / Math.max(sourceWidth, sourceHeight));
    const width = Math.round(sourceWidth * scale / 2) * 2, height = Math.round(sourceHeight * scale / 2) * 2;
    if (width === canvas.width && height === canvas.height) return false;
    Object.assign(canvas, { width, height });
    extent = [width / Math.max(width, height), height / Math.max(width, height)];
    return true;
  }
  measure(sourceWidth, sourceHeight);
  const context = canvas.getContext('webgpu'), format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  const small = document.createElement('canvas');
  small.width = small.height = INPUT_SIZE;
  const pixels = small.getContext('2d', { willReadFrequently: true });
  const logo = createLogo();
  const gpu = createCycleGpu(device, canvas, format, ENGINE_POLICY.count, () => logo, true, () => ({ top: 0, bottom: 0 }));
  const model = await createPersonModel(device, person.buffer.slice(person.byteOffset, person.byteOffset + person.byteLength));
  // Time it on this GPU: a slow one spreads each search over several drawn frames.
  const blank = new Float32Array(INPUT_SIZE * INPUT_SIZE * 4);
  let fastest = Infinity;
  for (let i = 0; i < 3; i++) {
    const began = performance.now();
    await model.segment(blank);
    fastest = Math.min(fastest, performance.now() - began);
  }
  const slices = Math.max(1, Math.min(ENGINE_POLICY.maxSlices, Math.round(fastest / ENGINE_POLICY.sliceMs)));
  const portrait = createPortrait(PARCEL_POLICY.targetGrid, INPUT_SIZE);
  const clock = createCycleClock(), formation = FawnFormation.transition(CYCLE_POLICY.formation);
  const interaction = createCycleInteraction(canvas, { schedule() {}, isPaused: () => false, weights: () => clock.state().weights });
  formation.reset(true, true);
  // Open directly on the chosen effect.
  while (clock.state().effect !== effect || clock.state().transitioning) clock.advance(CYCLE_POLICY.chosenS, effect);
  let time = 0, visible = false, seenAt = 0, arrivedAt = 0, returnAge = null;
  let searching = false, shape = null, lastSeen = null, motionAt = -Infinity, turn = null, queued = 0;
  function place(found) {
    if (found) {
      if (!visible) { arrivedAt = time; interaction.scatter(); }
      visible = true; seenAt = time; returnAge = null;
      shape = found;
      gpu.setTargets(shape.targets, shape.raster, shape.area);
    } else if (visible && time - seenAt > ENGINE_POLICY.lostS) {
      visible = false; returnAge = 0; shape = null;
      gpu.retarget(); gpu.easeReturn(1);
    }
  }
  return {
    canvas,
    get alive() { return alive; },
    // The material carries on through a change of size; only the picture is cut anew.
    resize(sourceWidth, sourceHeight) {
      if (!alive || !measure(sourceWidth, sourceHeight)) return;
      gpu.resize();
      if (shape) gpu.setTargets(shape.targets, shape.raster, shape.area);
    },
    // Copies what it needs from the frame before returning. A frame that comes during a search is skipped.
    see(frame, spread) {
      if (!alive || searching) return;
      searching = true;
      pixels.drawImage(frame, 0, 0, INPUT_SIZE, INPUT_SIZE);
      const rgba = pixels.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
      const now = frame.timestamp / 1e6, gap = lastSeen === null ? 0 : Math.max(0, now - lastSeen);
      lastSeen = now;
      model.segment(rgba, gap < ENGINE_POLICY.motionGapS ? gap : 0, spread ? slices : 1, () => new Promise(resolve => { turn = resolve; })).then(mask => {
        if (!alive) return;
        motionAt = performance.now();
        const progress = visible ? Math.min(1, (time - arrivedAt) / ENGINE_POLICY.arrivalS) : 0;
        place(portrait.update(rgba, mask, extent, progress ** 3));
      }).catch(error => { if (alive) console.warn('Fawn: a camera frame could not be read.', error); }).finally(() => { searching = false; });
    },
    // Lets a spread search take its next slice, even when nothing is drawn.
    next() { const waiting = turn; turn = null; waiting?.(); },
    // False when the GPU is still behind, so the caller can leave this frame out.
    draw(gap, chosen) {
      this.next();
      if (!alive || queued >= ENGINE_POLICY.maxQueued) return false;
      const dt = Math.min(CYCLE_POLICY.maxDtS, gap);
      const cycle = clock.advance(dt, chosen);
      const interacting = interaction.advance(dt, cycle.weights);
      if (cycle.completed) formation.retarget();
      const formed = formation.advance(dt, true, cycle.transitioning, interacting, cycle.blend, visible);
      if (returnAge !== null) {
        returnAge += dt;
        const back = Math.min(1, returnAge / ENGINE_POLICY.returnS);
        gpu.easeReturn(1 - back ** 3);
        if (back === 1) returnAge = null;
      }
      time += dt;
      const moving = Math.exp(-(performance.now() - motionAt) / 1000 / ENGINE_POLICY.motionHoldS);
      gpu.uniforms(dt, time, formed, interaction.pointer, ENGINE_POLICY.steps, cycle.weights, interaction.burst, 1,
        { buffer: model.motion, strength: moving }, cycle.transitioning ? SCENE_ORDER.indexOf(cycle.next) : -1);
      const encoder = device.createCommandEncoder({ label: 'Fawn call frame' });
      if (cycle.started) gpu.prepareScene(encoder, cycle.next);
      if (dt > 0) {
        gpu.simulate(encoder, cycle.effect, ENGINE_POLICY.steps);
        if (cycle.transitioning) gpu.simulate(encoder, cycle.next, ENGINE_POLICY.steps);
        gpu.advanceParcels(encoder);
      }
      gpu.draw(encoder, context.getCurrentTexture().createView(), cycle.weights, time, cycle.elapsedS, formed);
      device.queue.submit([encoder.finish()]);
      queued++;
      device.queue.onSubmittedWorkDone().finally(() => { queued--; });
      interaction.consume();
      return true;
    },
    destroy() {
      if (!alive) return;
      alive = false;
      this.next();
      model.destroy(); gpu.destroy(); context.unconfigure(); device.destroy();
    },
  };
}
