// jax-js fluid simulation page (Navier-Stokes on the whole canvas). A frame ends
// when the GPU has finished it; the page would then wait for the display.

import { concatenate } from '../environment.mjs';
import { importPage } from './jax-js-page.mjs';

const SIZE = [1200, 800];

async function run({ path, step, begin }) {
  let device, target, mount, page;
  const finished = Promise.withResolvers();
  const context = {
    configure(options) {
      device = options.device;
      const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
      target = device.createTexture({ size: SIZE, format: options.format, usage });
    },
    getCurrentTexture: () => target,
  };
  navigator.gpu.getPreferredCanvasFormat ??= () => 'bgra8unorm';
  globalThis.page = { onMount(callback) { mount = callback; }, canvas: { clientWidth: SIZE[0], clientHeight: SIZE[1], getContext: () => context } };
  globalThis.$state = value => value;
  globalThis.requestAnimationFrame = callback => {
    device.queue.onSubmittedWorkDone().then(() => {
      if (step()) { page.stop(); finished.resolve(); }
      callback(performance.now());
    }, finished.reject);
  };
  page = await importPage(path, 'fluid-sim', [['import { page } from "$app/state";', '']], `
    canvas = globalThis.page.canvas;
    export const stop = () => { running = false; };
    export const state = () => [velocity, material];`);
  begin();
  mount();
  await finished.promise;
  await device.queue.onSubmittedWorkDone();
  return concatenate(await Promise.all(page.state().map(array => array.data())));
}

export { run };
