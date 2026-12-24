// What an app waits for: the time from the start of the process until its first 1, 10 and 50 compute pipelines exist.
// Every run is a new process, the runtimes take turns, and the shaders are the repository's own compute kernels.
//   DOE_WEBGPU_LIB=<C library> node tests/first-pipelines.js [--runs 15] [--runtimes c,js] [--shaders <folder>,<folder>]
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const COUNTS = [1, 10, 50];
const STEPS = ['import', 'adapter', 'device'];
const PROCESS_TIMEOUT_MS = 60_000;
const STRIDE = 7; // each run starts at another shader, so that no single one decides the first pipeline
const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));
const KERNEL_FOLDERS = ['bench/inference-pipeline/kernels', 'bench/kernels'];
const PACKAGE_ENTRY = join(REPOSITORY, 'packages/doe-gpu/src/index.js');

/** Compute shaders that need no optional feature, constant or option, in a fixed order. */
function readShaders(folders) {
  const paths = folders.flatMap(folder => readdirSync(folder).filter(name => name.endsWith('.wgsl')).sort()
    .map(name => join(folder, name)));
  return paths.map(path => ({ path, code: readFileSync(path, 'utf8') }))
    .filter(({ code }) => /@compute/.test(code) && !/^\s*(enable|requires)\b/m.test(code));
}

/** One process: open a device, make the pipelines, print the time of every step. */
async function measure({ software, folders, run }) {
  const all = readShaders(folders);
  const shaders = Array.from(
    { length: Math.min(all.length, COUNTS.at(-1)) },
    (_, i) => all[(run * STRIDE + i) % all.length]
  );
  const marks = { start: performance.now() };
  const { create } = await import(pathToFileURL(PACKAGE_ENTRY));
  const gpu = create([]);
  marks.import = performance.now();
  const adapter = await gpu.requestAdapter({ forceFallbackAdapter: software });
  marks.adapter = performance.now();
  const device = await adapter.requestDevice();
  marks.device = performance.now();
  const pipelines = [];
  device.pushErrorScope('validation');
  for (const { code } of shaders) {
    const entryPoint = /@compute[^{]*?\bfn\s+(\w+)/.exec(code)[1];
    device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code }), entryPoint },
    });
    pipelines.push(performance.now());
  }
  const error = await device.popErrorScope();
  if (error) throw new Error(error.message);
  console.log(JSON.stringify({ marks, pipelines }));
  device.destroy();
}

const median = values => values.toSorted((a, b) => a - b)[values.length >> 1];

function compare({ runs, runtimes, software, folders }) {
  const results = new Map(runtimes.map(runtime => [runtime, []]));
  for (let run = 0; run < runs; run++) {
    for (const runtime of run % 2 === 0 ? runtimes : runtimes.toReversed()) {
      const child = spawnSync(
        process.execPath,
        [fileURLToPath(import.meta.url), '--child', JSON.stringify({ software, folders, run })],
        {
          encoding: 'utf8',
          timeout: PROCESS_TIMEOUT_MS,
          env: { ...process.env, DOE_WEBGPU_RUNTIME: runtime, MESA_SHADER_CACHE_DISABLE: 'true' },
        }
      );
      if (child.status !== 0) throw new Error(`${runtime}, run ${run}: ${child.error?.message ?? child.stderr}`);
      results.get(runtime).push(JSON.parse(child.stdout.trim().split('\n').at(-1)));
    }
  }
  const made = Math.min(...[...results.values()].flat().map(({ pipelines }) => pipelines.length));
  const counts = COUNTS.filter(count => count <= made);
  const rows = [...results].map(([runtime, list]) => {
    const row = { runtime };
    let previous = 'start';
    for (const step of STEPS) {
      const from = previous;
      row[step] = median(list.map(({ marks }) => marks[step] - marks[from]));
      previous = step;
    }
    for (const n of counts) {
      row[`first ${n}`] = median(list.map(({ marks, pipelines }) => pipelines[n - 1] - marks.device));
    }
    for (const n of counts) row[`until ${n}`] = median(list.map(({ pipelines }) => pipelines[n - 1]));
    return row;
  });
  console.log(
    `medians of ${runs} processes, ms; "first" counts from the device, "until" from the start of the process`
  );
  console.table(rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
    [key, typeof value === 'number' ? Number(value.toFixed(1)) : value]))));
}

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
if (args[0] === '--child') {
  await measure(JSON.parse(args[1]));
} else {
  compare({
    runs: Number(option('--runs', '15')),
    runtimes: option('--runtimes', 'c,js').split(','),
    software: process.env.DOE_JS_ADAPTER_TYPE === 'software',
    folders: option('--shaders')?.split(',') ?? KERNEL_FOLDERS.map(folder => join(REPOSITORY, folder)),
  });
}
