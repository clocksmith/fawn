#!/usr/bin/env node
// The bundle runner compiles each declared module on a real device. WebGPU only
// reports a bad shader or a missing entry point, so the runner has to look for
// the error: a module that cannot run is never listed as compiled.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runProgramBundle } from '../../src/program-bundle-runner.js';
import { writeProgramBundle } from '../fixtures/program-bundle.js';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const WGSL = '@compute @workgroup_size(1) fn exact_entry() {}\n';
const providerOptions = {
  providers: [{
    id: 'doe',
    kind: 'module',
    module: new URL('../../src/native.js', import.meta.url).href,
    gpu: { kind: 'factory', path: 'create', args: [] },
    globals: Object.fromEntries(['GPUBufferUsage', 'GPUShaderStage', 'GPUMapMode', 'GPUTextureUsage']
      .map((name) => [name, `globals.${name}`])),
  }],
  adapterOptions: null,
  globals: { mode: 'none' },
};

(await requestNativeDeviceOrSkip('program bundle errors')).destroy();
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'doe-program-bundle-errors-'));
const run = async (name, module) => runProgramBundle({
  programBundlePath: await writeProgramBundle(path.join(root, name), module), providerOptions,
});
try {
  const { compiledModules } = await run('valid', { wgsl: WGSL, entry: 'exact_entry' });
  assert.deepEqual(compiledModules, [{ id: 'kernel', compiled: true, entryPoint: 'exact_entry' }]);
  await assert.rejects(run('shader', { wgsl: 'not a shader\n', entry: 'exact_entry' }), /WGSL compile failed/);
  await assert.rejects(run('entry', { wgsl: WGSL, entry: 'missing_entry' }),
    (error) => error.name === 'GPUPipelineError' && error.message.length > 0, 'a missing entry point');
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
console.log('ok: the bundle runner rejects a bad shader and a missing entry point');
