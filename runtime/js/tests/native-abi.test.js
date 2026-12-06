// Compile and execute unchanged and extended C11 WebGPU consumers against
// runtime/js/native-abi.c + Node JS host without calling Doe C or Dawn.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBufferDevice } from '../buffer-device.js';
import { createComputeSurface } from '../compute-device.js';
import { serveNativeAbiSocket } from '../native-abi-bridge.js';
import { createGPU } from '../provider-adapter.js';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

// In-process JS software compute+buffer driver (zero Doe C / zero Dawn) so C ABI
// tests verify real end-to-end C <-> JS marshaling, shader compilation, dispatch,
// clearBuffer, copyBufferToBuffer, error scopes, and mapping even without a GPU ICD.
function createSoftwareJsGpu() {
  const driver = {
    allocate(size) {
      return new Uint8Array(size);
    },
    release() {},
    write(buf, offset, bytes) {
      buf.set(bytes, offset);
    },
    read(buf, offset, length) {
      return buf.slice(offset, offset + length);
    },
    async copy(batch) {
      for (const { src, srcOffset, dst, dstOffset, length } of batch) {
        dst.set(src.subarray(srcOffset, srcOffset + length), dstOffset);
      }
    },
    createTexture() { throw new Error('Unexpected texture allocation in ABI fixture'); },
    createSampler(descriptor) {
      if (descriptor.label === 'native sampler') {
        assert.equal(descriptor.addressModeU, 'repeat');
        assert.equal(descriptor.addressModeV, 'mirror-repeat');
        assert.equal(descriptor.magFilter, 'linear');
        assert.equal(descriptor.compare, 'less-equal');
        assert.equal(descriptor.lodMinClamp, 1.5);
        assert.equal(descriptor.lodMaxClamp, 4.25);
      }
      return descriptor;
    },
    releaseSampler() {},
    compileShader(code, entryPoint, stage, constants) {
      assert.equal(entryPoint, 'transform');
      assert.ok(code.includes('src[gid.x] * multiplier + bias'));
      assert.equal(stage, 'compute');
      assert.deepEqual({ ...constants }, { multiplier: 3, '7': 7 });
      return {
        workgroupSize: [1, 1, 1],
        bindings: [
          { index: 0, group: 0, binding: 0, access: 'read' },
          { index: 1, group: 0, binding: 1, access: 'read_write' },
        ],
      };
    },
    createComputePipeline(shader) {
      return shader;
    },
    releaseComputePipeline() {},
    async dispatchCompute(pipeline, buffers, _lengths, counts) {
      void pipeline;
      const src = new Uint32Array(buffers[0].buffer, buffers[0].byteOffset, buffers[0].byteLength / 4);
      const dst = new Uint32Array(buffers[1].buffer, buffers[1].byteOffset, buffers[1].byteLength / 4);
      for (let i = 0; i < counts[0]; i++) {
        dst[i] = (src[i] * 3 + 7) >>> 0;
      }
    },
    close() {},
  };

  return {
    async requestAdapter({ forceFallbackAdapter = false } = {}) {
      void forceFallbackAdapter;
      const info = Object.freeze({
        vendor: 'doe-js',
        architecture: 'js-software',
        device: '0',
        description: 'Doe JS Software Test Adapter',
        isFallbackAdapter: true,
      });
      const sampleDevice = createBufferDevice(driver, createComputeSurface);
      const limits = sampleDevice.limits;
      sampleDevice.destroy();
      return Object.freeze({
        info,
        limits,
        async requestDevice({ requiredLimits, requiredFeatures, label, defaultQueue }) {
          if (requiredLimits.maxBindGroups > limits.maxBindGroups) throw new RangeError('Unsupported maxBindGroups');
          if (requiredFeatures.length) {
            assert.deepEqual(requiredFeatures, ['timestamp-query']);
            throw new TypeError('Unsupported timestamp query');
          }
          if (label === 'fixture device') {
            assert.deepEqual(requiredLimits, { maxBindGroups: 1 });
            assert.equal(defaultQueue.label, 'queue');
          }
          const device = createBufferDevice(driver, createComputeSurface);
          const encode = device.createCommandEncoder;
          device.createCommandEncoder = descriptor => {
            const encoder = encode(descriptor);
            if (descriptor.label === 'encode initial') {
              assert.equal(encoder.label, descriptor.label);
              const finish = encoder.finish;
              encoder.finish = desc => {
                assert.equal(encoder.label, 'encode renamed');
                assert.equal(device.label, 'device renamed');
                assert.equal(device.queue.label, 'queue renamed');
                const buffer = finish(desc);
                assert.equal(buffer.label, 'commands initial');
                return buffer;
              };
              const submit = device.queue.submit;
              device.queue.submit = buffers => {
                assert.equal(buffers[0].label, 'commands renamed');
                return submit(buffers);
              };
            }
            return encoder;
          };
          return device;
        },
      });
    },
  };
}

function compileConsumerAddon(stage, consumerSource) {
  const cc = process.env.CC || 'cc';
  const nodeHeaders = process.env.NODE_HEADERS
    || resolve(dirname(process.execPath), '../include/node');
  const flags = ['-std=c11', '-O2', '-fPIC', '-Wall', '-Wextra', '-Werror', '-D_POSIX_C_SOURCE=200809L'];
  const linker = process.platform === 'darwin'
    ? ['-bundle', '-undefined', 'dynamic_lookup']
    : ['-shared'];

  const consumerObj = join(stage, 'consumer.o');
  const abiObj = join(stage, 'native-abi.o');
  const hostObj = join(stage, 'host.o');
  const addonPath = join(stage, 'native_abi_consumer.node');

  execFileSync(cc, [
    ...flags,
    '-I', join(REPO_ROOT, 'runtime/vendor/webgpu-headers'),
    '-I', join(REPO_ROOT, 'runtime/c/native/tests'),
    '-Dmain=doe_consumer_main',
    '-c', consumerSource,
    '-o', consumerObj,
  ], { stdio: 'inherit' });
  execFileSync(cc, [
    ...flags,
    '-I', join(REPO_ROOT, 'runtime/vendor/webgpu-headers'),
    '-c', join(REPO_ROOT, 'runtime/js/native-abi.c'),
    '-o', abiObj,
  ], { stdio: 'inherit' });
  execFileSync(cc, [
    ...flags,
    '-I', nodeHeaders,
    '-c', join(REPO_ROOT, 'runtime/js/tests/native-abi-host.c'),
    '-o', hostObj,
  ], { stdio: 'inherit' });
  execFileSync(cc, [
    ...linker,
    abiObj,
    consumerObj,
    hostObj,
    '-o', addonPath,
  ], { stdio: 'inherit' });

  return addonPath;
}

async function runConsumerAddon(addonPath, createGpu) {
  const addon = require(addonPath);
  const negative = addon.probeMissingHost();
  assert.equal(negative.failedClosed, true);
  assert.equal(negative.reason, 'missing_js_host_socket');

  const { fd, done } = addon.start();
  const socket = new Socket({ fd, readable: true, writable: true });
  try {
    const summary = await serveNativeAbiSocket(socket, { createGpu });
    const exitCode = await done;
    assert.equal(exitCode, 0);
    assert.equal(summary.objectsRemaining, 0);
    assert.equal(summary.futuresRemaining, 0);
    return summary;
  } finally {
    socket.destroy();
  }
}

test('native-abi runs unchanged C readback_placement.c on JS host and fails closed without host', async () => {
  const stage = mkdtempSync(join(tmpdir(), 'doe-native-abi-readback-'));
  try {
    const addonPath = compileConsumerAddon(
      stage,
      join(REPO_ROOT, 'runtime/c/native/tests/readback_placement.c'),
    );
    const summary = await runConsumerAddon(addonPath, createSoftwareJsGpu);
    assert.equal(summary.stats.submitted, 1);
    assert.equal(summary.stats.mappedRanges, 4);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

test('native-abi runs unchanged C write_order.c on JS host', async () => {
  const stage = mkdtempSync(join(tmpdir(), 'doe-native-abi-write-order-'));
  try {
    const addonPath = compileConsumerAddon(
      stage,
      join(REPO_ROOT, 'runtime/c/native/tests/write_order.c'),
    );
    const summary = await runConsumerAddon(addonPath, createSoftwareJsGpu);
    assert.ok(summary.stats.submitted >= 15);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

test('native-abi runs expanded C compute, shader, pipeline, debug group, workDone, and error scope consumer', async () => {
  const stage = mkdtempSync(join(tmpdir(), 'doe-native-abi-compute-'));
  try {
    const addonPath = compileConsumerAddon(
      stage,
      join(REPO_ROOT, 'runtime/js/tests/native-abi-consumer.c'),
    );
    const summary = await runConsumerAddon(addonPath, createSoftwareJsGpu);
    assert.equal(summary.stats.submitted, 2);
    assert.equal(summary.stats.mappedRanges, 6);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

test('native-abi executes expanded C consumer on real Vulkan software adapter when configured', {
  skip: !process.env.DOE_JS_VULKAN_NODE_ABI || process.env.DOE_JS_VULKAN_ADAPTER_TYPE !== 'software',
}, async () => {
  const stage = mkdtempSync(join(tmpdir(), 'doe-native-abi-vk-'));
  try {
    const addonPath = compileConsumerAddon(
      stage,
      join(REPO_ROOT, 'runtime/js/tests/native-abi-consumer.c'),
    );
    const summary = await runConsumerAddon(
      addonPath,
      () => createGPU({ backend: 'vulkan', adapterType: 'software' }),
    );
    assert.equal(summary.stats.submitted, 2);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});
