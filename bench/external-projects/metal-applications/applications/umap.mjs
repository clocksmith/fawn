// umap-gpu: a two-dimensional layout of 20,000 points in ten clusters. The library
// builds the neighbour graph on the CPU; the sample is the optimization on the GPU.

import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const POINTS = 20000, DIMENSIONS = 32, CLUSTERS = 10, SPREAD = 10;

/** The graph library names its file for bundlers only and starts only where it sees a page. */
function findGraphLibrary(path) {
  const file = ['hnswlib.mjs', 'hnswlib.js', 'index.js'].map(name => path('node_modules/hnswlib-wasm/dist', name)).find(existsSync);
  const url = pathToFileURL(file).href;
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'hnswlib-wasm' ? { url, format: 'module', shortCircuit: true } : next(specifier, context),
  });
  globalThis.window = globalThis;
  globalThis.document = { currentScript: null };
  globalThis.location = { href: url };
}

async function run({ path, step }) {
  findGraphLibrary(path);
  const { UMAP } = await import('umap-gpu');
  const centers = Array.from({ length: CLUSTERS }, () => Array.from({ length: DIMENSIONS }, () => Math.random() * SPREAD));
  const points = Array.from({ length: POINTS }, (_, i) => centers[i % CLUSTERS].map(x => x + Math.random()));
  let embedding, finished;
  do {
    const umap = new UMAP({ seed: 42, nEpochs: 500 });
    let optimizing;
    await umap.fit(points, () => { optimizing ??= performance.now(); });
    finished = step(performance.now() - optimizing);
    ({ embedding } = umap);
  } while (!finished);
  return Float32Array.from(embedding);
}

export { run };
