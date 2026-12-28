#!/usr/bin/env node
// One application in one process with one provider. Prints one JSON line.
// usage: run-application.mjs APPLICATION PROVIDER --workspace DIR --doe DIR --library FILE [--dxc FILE] [--samples N] [--warm N] [--output FILE]

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { installProvider, loadedLibraries, seedRandom, useWorkspace } from './environment.mjs';
import { peakBytes as readPeakBytes } from './platform.mjs';
import { quantile } from './statistics.mjs';

const text = { type: 'string' };
const { positionals: [name, provider], values: options } = parseArgs({
  allowPositionals: true,
  options: { workspace: text, doe: text, library: text, dxc: text, samples: text, warm: text, output: text },
});

const path = useWorkspace(options.workspace);
await installProvider(provider, { path, doePackage: options.doe, doeLibrary: options.library, dxc: options.dxc });
let cleanup;
try {
  await runApplication(release => { cleanup = release; });
} catch (error) {
  fail(error);
} finally {
  // Retain application resources through the CPU, memory and output readings.
  // Their cleanup may itself use the GPU and must finish before provider teardown.
  try {
    if (cleanup) await cleanup();
  } catch (error) {
    fail(error);
  }
  // Dawn holds the event loop open while its GPU is reachable. Let Node run
  // native cleanup before unloading the driver, including on a failed sample.
  delete navigator.gpu;
}

function fail(error) {
  console.error(error);
  process.exitCode = 1;
}

async function runApplication(onCleanup) {
  seedRandom(1);
  const { run } = await import(`./applications/${name}.mjs`);

  const samples = [];
  let firstMs, cpu, last;
  const started = performance.now();
  const warm = Number(options.warm), wanted = Number(options.samples);
  /** Called by the application after every completed step. True once it may stop. */
  const step = (ms = performance.now() - last) => {
    if (firstMs === undefined) firstMs = performance.now() - started;
    else samples.push(ms);
    if (samples.length === warm) cpu = process.cpuUsage();
    last = performance.now();
    return samples.length >= warm + wanted;
  };
  const output = await run({ path, step, provider, onCleanup, begin: () => { last = performance.now(); } });
  cpu = process.cpuUsage(cpu);
  const measured = samples.slice(warm, warm + wanted);
  if (measured.length !== wanted) throw new Error(`${name} gave ${measured.length} of ${wanted} samples`);
  const peakBytes = readPeakBytes();
  const sha256 = data => createHash('sha256').update(data).digest('hex');
  const [library, ...companions] = loadedLibraries(provider).map(file => ({ name: basename(file), sha256: sha256(readFileSync(file)) }));
  const bytes = new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
  if (options.output) writeFileSync(options.output, bytes);

  process.stdout.write(`${JSON.stringify({
    application: name, provider, library, companions,
    firstMs, mean: measured.reduce((a, b) => a + b) / wanted, p50: quantile(measured, 0.5), p95: quantile(measured, 0.95), cpuMs: (cpu.user + cpu.system) / 1000 / wanted, peakBytes,
    output: sha256(bytes), samples: measured.map(ms => Number(ms.toFixed(4))),
  })}\n`);
}
