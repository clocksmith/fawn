// jax-js MNIST page: trains the page's MLP on the full data set. The page reports
// every batch, and a batch ends with its loss on the host.

import { readFileSync, writeFileSync } from 'node:fs';
import { concatenate } from '../environment.mjs';
import { importPage } from './jax-js-page.mjs';

const DATA = 'jax-js/website/src/lib/dataset/mnist.ts';
const FETCH = 'import { cachedFetch } from "@jax-js/loaders";';

async function run({ path, step, begin }) {
  const data = readFileSync(path(DATA), 'utf8');
  if (!data.includes(FETCH)) throw new Error('mnist: the data module no longer uses cachedFetch');
  writeFileSync(path('mnist-data.generated.ts'), data.replace(FETCH, 'const { cachedFetch } = globalThis.page;'));
  let mount, stopped = false;
  globalThis.page = {
    onMount(callback) { mount = callback; },
    cachedFetch: async url => new Uint8Array(readFileSync(path('mnist', url.split('/').at(-1)))),
    canvas: { width: 280, height: 280, getContext: () => ({ fillRect() {} }) },
  };
  globalThis.$state = Object.assign(value => value, { raw: value => value });
  globalThis.$derived = value => value;
  globalThis.$effect = () => {};
  const page = await importPage(path, 'mnist', [
    ['import LineChart from "$lib/chart/LineChart.svelte";', ''],
    ['"$lib/dataset/mnist"', '"./mnist-data.generated.ts"'],
  ], `
    canvas = globalThis.page.canvas;
    export { run, stop, changeModelType };
    export const params = () => latestParams;`);
  const { log } = console;
  // Between two epochs the page tests the model, which is not a training batch.
  console.log = line => {
    if (!/^batch \d+\/\d+ completed/.test(line)) begin();
    else if (!stopped && step()) { stopped = true; page.stop(); }
  };
  await mount();
  page.changeModelType('MLP');
  begin();
  await page.run();
  console.log = log;
  const params = page.params();
  return concatenate(await Promise.all(Object.keys(params).sort().map(name => params[name].ref.data())));
}

export { run };
