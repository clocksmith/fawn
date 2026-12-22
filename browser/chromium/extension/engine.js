// The page's material without the page: one camera frame in, one finished frame out.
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
const ENGINE_POLICY = Object.freeze({ maxSide: 1280, count: 65536, steps: 4, lostS: 0.7, arrivalS: 3, returnS: 5 });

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
  const scale = Math.min(1, ENGINE_POLICY.maxSide / Math.max(sourceWidth, sourceHeight));
  const width = Math.round(sourceWidth * scale / 2) * 2, height = Math.round(sourceHeight * scale / 2) * 2;
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width, height });
  // The canvas never joins the page, so it states its own layout size.
  Object.defineProperties(canvas, { clientWidth: { value: width }, clientHeight: { value: height } });
  const context = canvas.getContext('webgpu'), format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  const small = document.createElement('canvas');
  small.width = small.height = INPUT_SIZE;
  const pixels = small.getContext('2d', { willReadFrequently: true });
  const logo = createLogo(), side = Math.max(width, height), extent = [width / side, height / side];
  const gpu = createCycleGpu(device, canvas, format, ENGINE_POLICY.count, () => logo, true, () => ({ top: 0, bottom: 0 }));
  const model = await createPersonModel(device, person.buffer.slice(person.byteOffset, person.byteOffset + person.byteLength));
  const portrait = createPortrait(PARCEL_POLICY.targetGrid, INPUT_SIZE);
  const clock = createCycleClock(), formation = FawnFormation.transition(CYCLE_POLICY.formation);
  const interaction = createCycleInteraction(canvas, { schedule() {}, isPaused: () => false, weights: () => clock.state().weights });
  formation.reset(true, true);
  // Open directly on the chosen effect.
  while (clock.state().effect !== effect || clock.state().transitioning) clock.advance(CYCLE_POLICY.chosenS, effect);
  let last = null, time = 0, visible = false, seenAt = 0, arrivedAt = 0, returnAge = null;
  return {
    canvas,
    async render(frame, chosen) {
      const now = frame.timestamp / 1e6, gap = last === null ? 0 : Math.max(0, now - last);
      const dt = Math.min(CYCLE_POLICY.maxDtS, gap);
      last = now;
      pixels.drawImage(frame, 0, 0, INPUT_SIZE, INPUT_SIZE);
      const rgba = pixels.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
      const mask = await model.segment(rgba, gap < 0.25 ? gap : 0);
      if (!alive) return false;
      const progress = visible ? Math.min(1, (time - arrivedAt) / ENGINE_POLICY.arrivalS) : 0;
      const shape = portrait.update(rgba, mask, extent, progress ** 3);
      if (shape) {
        if (!visible) { arrivedAt = time; interaction.scatter(); }
        visible = true; seenAt = time; returnAge = null;
        gpu.setTargets(shape.targets, shape.raster, shape.area);
      } else if (visible && time - seenAt > ENGINE_POLICY.lostS) {
        visible = false; returnAge = 0;
        gpu.retarget(); gpu.easeReturn(1);
      }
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
      gpu.uniforms(dt, time, formed, interaction.pointer, ENGINE_POLICY.steps, cycle.weights, interaction.burst, 1,
        { buffer: model.motion, strength: 1 }, cycle.transitioning ? SCENE_ORDER.indexOf(cycle.next) : -1);
      const encoder = device.createCommandEncoder({ label: 'Fawn call frame' });
      if (cycle.started) gpu.prepareScene(encoder, cycle.next);
      if (dt > 0) {
        gpu.simulate(encoder, cycle.effect, ENGINE_POLICY.steps);
        if (cycle.transitioning) gpu.simulate(encoder, cycle.next, ENGINE_POLICY.steps);
        gpu.advanceParcels(encoder);
      }
      gpu.draw(encoder, context.getCurrentTexture().createView(), cycle.weights, time, cycle.elapsedS, formed);
      device.queue.submit([encoder.finish()]);
      interaction.consume();
      return true;
    },
    destroy() {
      if (!alive) return;
      alive = false;
      model.destroy(); gpu.destroy(); context.unconfigure(); device.destroy();
    },
  };
}
