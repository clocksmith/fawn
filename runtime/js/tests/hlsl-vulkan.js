// Numerical control for emitted HLSL using an independent compiler and software Vulkan.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBufferDevice } from '../buffer-device.js';
import { createComputeSurface } from '../compute-device.js';
import { openTransport } from '../node-vulkan.js';
import { openVulkanBufferDriver } from '../vulkan-buffer-driver.js';
import { compileWGSLToHLSL } from '../wgsl-hlsl.js';

function compileShader(source, entry, stage, constants) {
  const shader = compileWGSLToHLSL(source, entry, stage, constants);
  const dir = mkdtempSync(join(tmpdir(), 'doe-hlsl-control-'));
  try {
    const input = join(dir, 'kernel.hlsl');
    const output = join(dir, 'kernel.spv');
    writeFileSync(input, shader.hlsl);
    execFileSync(process.env.DOE_JS_GLSLANG ?? 'glslangValidator', [
      '-D', '-V', '--target-env', 'vulkan1.1', '-S', 'comp', '-e', shader.entryPoint,
      '-o', output, input,
    ]);
    execFileSync('spirv-val', ['--target-env', 'vulkan1.1', output]);
    const bytes = readFileSync(output);
    return { ...shader, spirv: new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function requestRawDevice() {
  const driver = openVulkanBufferDriver(openTransport(), 'software');
  try {
    const device = createBufferDevice({ ...driver, compileShader }, createComputeSurface);
    return Object.assign(device, { adapterInfo: { ...driver.info, shaderCompiler: 'WGSL to HLSL to glslang SPIR-V' } });
  } catch (error) {
    driver.close();
    throw error;
  }
}
