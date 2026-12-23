import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  loadClosedProgramBundle,
  runProgramBundle,
} from '../../src/program-bundle-runner.js';
import { transcript, wgslPath, writeProgramBundle } from '../fixtures/program-bundle.js';

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'doe-program-bundle-'));
const wgsl = '@compute @workgroup_size(1) fn exact_entry() {}\n';

try {
  const bundlePath = await writeProgramBundle(tmpRoot, { wgsl, entry: 'exact_entry' });
  const loaded = await loadClosedProgramBundle(bundlePath);
  assert.equal(loaded.files.size, 2);

  const providerModule = new URL('../fixtures/provider-v1.js', import.meta.url).href;
  const result = await runProgramBundle({
    programBundlePath: bundlePath,
    providerOptions: {
      providers: [{
        id: 'test-provider',
        kind: 'module',
        module: providerModule,
        gpu: { kind: 'factory', path: 'createFakeGPU', args: ['closed-bundle'] },
        globals: {
          GPUBufferUsage: 'globals.GPUBufferUsage',
          GPUShaderStage: 'globals.GPUShaderStage',
          GPUMapMode: 'globals.GPUMapMode',
          GPUTextureUsage: 'globals.GPUTextureUsage',
        },
      }],
      adapterOptions: null,
      globals: { mode: 'none' },
    },
    execution: {
      hostBridge: {
        createTextGenerationProgram() {
          return {
            async execute() {
              return { referenceTranscript: transcript };
            },
          };
        },
      },
    },
  });
  assert.equal(result.schemaValid, true);
  assert.equal(result.providerAvailable, true);
  assert.equal(result.executed, true);
  assert.equal(result.transcriptMatched, true);
  assert.deepEqual(result.compiledModules, [{ id: 'kernel', compiled: true, entryPoint: 'exact_entry' }]);

  await fs.writeFile(path.join(tmpRoot, wgslPath), `${wgsl}// tampered\n`, 'utf8');
  await assert.rejects(
    () => loadClosedProgramBundle(bundlePath),
    /hash\/size mismatch/,
  );
} finally {
  await fs.rm(tmpRoot, { recursive: true, force: true });
}

console.log('program-bundle runner contracts: ok');
