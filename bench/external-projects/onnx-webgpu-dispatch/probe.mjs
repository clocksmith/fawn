#!/usr/bin/env node
// One diagnostic process per invocation. Run under the machine's GPU lease.
// See README.md for the modes and interpretation of the timestamp intervals.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { hostname, release } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { installProvider, loadedLibrary, seedRandom, useWorkspace } from '../metal-applications/environment.mjs';
import { runWorker } from '../metal-applications/worker-process.mjs';
import { observe, sha256 } from './observe.mjs';

const text = { type: 'string' };
const { values: options } = parseArgs({ options: {
  workspace: text, doe: text, library: text, dxc: text, out: text, provider: text, mode: text, variant: text,
  samples: text, warm: text, worker: { type: 'boolean' }, 'dawn-raw': { type: 'boolean' },
} });
const { provider, mode = 'plain', variant = 'base' } = options;
const application = 'sentence-embedding', samples = Number(options.samples ?? 5), warm = Number(options.warm ?? 5);
const dawnOptions = options['dawn-raw'] ? ['disable-dawn-features=timestamp_quantization'] : [];
if ((dawnOptions.length && provider !== 'dawn') || !['dawn', 'doe', 'doe-js'].includes(provider) || !['plain', 'log', 'gpu'].includes(mode) ||
    !['base', 'no-subgroups', 'scalar-tiles'].includes(variant) || (variant === 'scalar-tiles' && provider === 'dawn') ||
    !Number.isSafeInteger(samples) || samples < 1 || samples > 60 || !Number.isSafeInteger(warm) || warm < 0 ||
    !options.workspace || !options.out || !options.doe || !options.library)
  throw new Error('expected --provider dawn|doe|doe-js --workspace DIR --doe DIR --library FILE --out NEW_DIR ' +
    '[--mode plain|log|gpu] [--variant base|no-subgroups|scalar-tiles] [--warm N] [--samples 1..60] [--dxc FILE] [--dawn-raw]');

const outputPath = join(options.out, 'output.bin');
const digest = file => sha256(readFileSync(file));
const contract = JSON.parse(readFileSync(new URL('../metal-applications/contract.json', import.meta.url)));
const args = process.argv.slice(2);
if (!options.worker) {
  mkdirSync(options.out);
  const started = new Date().toISOString();
  const result = runWorker(application, provider, [fileURLToPath(import.meta.url), ...args, '--worker']);
  if (!result.error && (result.provider !== provider || result.output !== digest(outputPath))) throw new Error('worker output mismatch');
  const receipt = { qualified: false, started, finished: new Date().toISOString(), args, ...result };
  writeFileSync(join(options.out, 'run.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  if (result.error) throw new Error(result.error);
  console.log(JSON.stringify({ provider, mode, variant, output: result.output, meanMs: result.meanMs, out: options.out }));
} else {
  try {
    const result = await measure();
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (globalThis.navigator) delete navigator.gpu;
  }
}

function verifyInputs(path) {
  const { packages, files } = contract.inputs;
  const inputs = {};
  for (const key of ['minilm/model.onnx', 'package-lock.json', 'dawn/package-lock.json']) {
    inputs[key] = digest(path(key));
    if (inputs[key] !== files.find(f => f.path === key).sha256) throw new Error(`unexpected input ${key}`);
  }
  for (const key of ['node_modules/onnxruntime-web', 'dawn/node_modules/webgpu']) {
    inputs[key] = JSON.parse(readFileSync(path(key, 'package.json'))).version;
    if (inputs[key] !== packages[key]) throw new Error(`unexpected version of ${key}`);
  }
  inputs.application = digest(new URL('../metal-applications/applications/sentence-embedding.mjs', import.meta.url));
  inputs.contract = digest(new URL('../metal-applications/contract.json', import.meta.url));
  return inputs;
}

async function measure() {
  const path = useWorkspace(options.workspace);
  const inputs = verifyInputs(path);
  if (dawnOptions.length) {
    // Keep the frozen application's create([]) path unchanged. Only this diagnostic
    // can explicitly ask the pinned Node binding for higher precision.
    const dawn = await import(pathToFileURL(path('dawn/node_modules/webgpu/index.js')).href);
    Object.assign(globalThis, dawn.globals);
    const navigator = { gpu: dawn.create(dawnOptions), userAgent: 'Node.js' };
    Object.defineProperty(globalThis, 'navigator', { value: navigator, configurable: true });
  } else {
    await installProvider(provider, { path, doePackage: options.doe, doeLibrary: options.library, dxc: options.dxc });
  }
  const observer = observe({ mode, variant, samples });
  seedRandom(1);
  const { run } = await import('../metal-applications/applications/sentence-embedding.mjs');
  const times = [];
  let start;
  const output = await run({
    path, provider,
    begin() {
      if (times.length > warm) observer.begin();
      start = performance.now();
    },
    step() {
      times.push(performance.now() - start);
      observer.end();
      return times.length === 1 + warm + samples;
    },
  });
  if (output.length !== 8 * 128 * 384 || !output.every(Number.isFinite) || !output.some(value => value !== 0)) throw new Error('invalid MiniLM output');
  const wallMs = times.slice(warm + 1);
  if (wallMs.length !== samples) throw new Error('missing completed step');
  const trace = await observer.finish();
  const library = loadedLibrary(provider);
  const loaded = digest(library);
  if (provider === 'doe' && loaded !== digest(resolve(options.library))) throw new Error('unexpected Doe library');
  const bytes = new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
  writeFileSync(outputPath, bytes, { flag: 'wx' });
  const machine = { host: hostname(), os: process.platform, release: release(), arch: process.arch, node: process.version };
  const probe = Object.fromEntries(['probe', 'observe', 'scalar-tiles', 'timestamps'].map(name =>
    [name, digest(new URL(`./${name}.mjs`, import.meta.url))]));
  return { application, provider, mode, variant, machine, inputs, probe, dawnOptions, library: { name: basename(library), sha256: loaded },
    output: sha256(bytes), firstStepMs: times[0], warmMs: times.slice(1, warm + 1), wallMs,
    meanMs: wallMs.reduce((a, b) => a + b) / samples, ...trace };
}
