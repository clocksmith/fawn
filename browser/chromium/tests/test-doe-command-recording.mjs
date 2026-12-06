// Verify the shared command recording against ordinary WebGPU in an installed browser.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { forcedRuntimeArgs } from '../scripts/browser-runtime-selector.mjs';

const source = fileURLToPath(new URL('../../../packages/doe-gpu/', import.meta.url));
const baselineOnly = process.argv.includes('--baseline-only');
const nativeBatch = process.argv.includes('--native-fawn-command-batch');
const dawnWithFeature = process.argv.includes('--dawn-with-fawn-feature');
const x11Vulkan = process.argv.includes('--linux-x11-vulkan');
const executablePath = process.env.FAWN_COMMAND_TEST_BROWSER;
const doeLibrary = process.env.FAWN_COMMAND_TEST_DOE_LIBRARY;
const headless = process.env.FAWN_COMMAND_TEST_HEADLESS === '1';
const expectedBatchVersion = Number(process.env.FAWN_COMMAND_TEST_EXPECTED_BATCH_VERSION ?? 1);
assert([1, 2].includes(expectedBatchVersion), 'Expected native batch version must be 1 or 2.');
assert(!nativeBatch || (executablePath && !baselineOnly),
  'Native batch testing requires a patched Fawn executable and recording.');
assert(!dawnWithFeature || (executablePath && !nativeBatch),
  'Dawn feature isolation requires a patched Fawn executable in Dawn mode.');
assert(!x11Vulkan || (process.platform === 'linux' && !headless),
  'The Linux X11 Vulkan test requires a desktop session.');
const args = [];
if (dawnWithFeature) args.push(...forcedRuntimeArgs('dawn'));
if (nativeBatch) args.push(...(doeLibrary
  ? forcedRuntimeArgs('doe', doeLibrary) : ['--use-webgpu-runtime=doe']));
if (nativeBatch || dawnWithFeature) args.push('--enable-blink-features=FawnCommandBatch');
if (x11Vulkan) args.push('--ozone-platform=x11', '--use-angle=gl', '--enable-features=Vulkan');
const launch = {
  ...(executablePath ? { executablePath } : { channel: 'chrome' }),
  headless, args, chromiumSandbox: true,
  ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
};
const browser = await chromium.launch(launch);
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://127.0.0.1/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/') return route.fulfill({ body: '<!doctype html>' });
    const file = resolve(source, '.' + pathname);
    if (!file.startsWith(resolve(source) + sep)
        || !['.js', '.json'].some(suffix => file.endsWith(suffix))) {
      return route.fulfill({ status: 404 });
    }
    const contentType = file.endsWith('.json') ? 'application/json' : 'text/javascript';
    return route.fulfill({ body: await readFile(file), contentType });
  });
  await page.goto('http://127.0.0.1/');
  if (dawnWithFeature) {
    const versions = await page.evaluate(async () => {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU required');
      const device = await adapter.requestDevice();
      try {
        const { queue } = device;
        return [queue.fawnCommandBatchVersion, queue.fawnTextureCheckpointVersion];
      } finally { device.destroy(); }
    });
    assert.deepEqual(versions, [0, 0], 'Dawn must decline the compiled Doe-only features');
  }
  const evaluate = commandRecording => page.evaluate(async ({ commandRecording, nativeBatch }) => {
    const {
      createBrowserRuntime, createFawnCommandBackend, createBrowserCommandFrontend,
    } = await import('/src/browser.js');
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU required');
    const timestampQuery = adapter.features.has('timestamp-query');
    const native = await adapter.requestDevice({ requiredFeatures: timestampQuery ? ['timestamp-query'] : [] });
    const runtime = createBrowserRuntime({ commandRecording });
    const device = runtime.bindDevice(native);
    const buffers = [];
    const querySets = [];
    const buffer = (size, usage) => {
      const resource = device.createBuffer({ size, usage });
      buffers.push(resource);
      return resource;
    };
    try {
      const usage = GPUBufferUsage;
      const stride = device.limits.minStorageBufferOffsetAlignment;
      const input = buffer(stride + 4, usage.STORAGE | usage.COPY_DST);
      const output = buffer(4, usage.STORAGE | usage.COPY_SRC);
      const layout = device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE,
          buffer: { type: 'read-only-storage', hasDynamicOffset: true } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ] });
      const bindings = device.createBindGroup({ layout, entries: [
        { binding: 0, resource: { buffer: input, size: 4 } },
        { binding: 1, resource: { buffer: output } },
      ] });
      const pipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { entryPoint: 'main', module: device.createShaderModule({ code: `
          @group(0) @binding(0) var<storage, read> value: u32;
          @group(0) @binding(1) var<storage, read_write> result: u32;
          @compute @workgroup_size(1) fn main() { result = 3u * value; }
        ` }) },
      });
      const capture = async action => {
        device.pushErrorScope('validation');
        const value = action();
        const error = await device.popErrorScope();
        return { value, error: error?.constructor.name ?? null };
      };
      const batch = () => {
        const readback = buffer(4, usage.COPY_DST | usage.MAP_READ);
        const encoder = device.createCommandEncoder({ label: 'compute-and-copy' });
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        const offsets = new Uint32Array([stride]);
        pass.setBindGroup(0, bindings, offsets, 0, 1);
        offsets[0] = 0;
        pass.dispatchWorkgroups(1);
        pass.end();
        encoder.copyBufferToBuffer(output, 0, readback, 0, 4);
        return { readback, commands: encoder.finish({ label: 'output-readback' }) };
      };
      const read = async readback => {
        await readback.mapAsync(GPUMapMode.READ);
        try { return new Uint32Array(readback.getMappedRange())[0]; }
        finally { readback.unmap(); }
      };
      const upload = value => device.queue.writeBuffer(input, stride, new Uint32Array([value]));
      const first = batch();
      const second = batch();
      const recording = runtime.getCommandRecording?.(first.commands);
      device.queue.writeBuffer(input, 0, new Uint32Array([99]));
      upload(5);
      device.queue.submit([first.commands]);
      upload(7);
      device.queue.submit([second.commands]);
      const values = [await read(first.readback), await read(second.readback)];
      const resubmission = await capture(() => device.queue.submit([first.commands]));

      const doomed = buffer(4, usage.COPY_SRC);
      const staleEncoder = device.createCommandEncoder();
      staleEncoder.copyBufferToBuffer(doomed, 0, second.readback, 0, 4);
      const staleCommands = await capture(() => staleEncoder.finish());
      doomed.destroy();
      const destroyed = await capture(() => device.queue.submit([staleCommands.value]));

      const invalid = device.createCommandEncoder();
      const invalidRecord = await capture(() => invalid.copyBufferToBuffer(output, 0,
        second.readback, 0, 8));
      const invalidFinish = await capture(() => invalid.finish());
      const invalidSubmit = await capture(() => device.queue.submit([invalidFinish.value]));

      const renderModule = device.createShaderModule({ code: `
        @vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
          return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0, 1);
        }
        @fragment fn fragment() -> @location(0) vec4f { return vec4f(1, 0, 1, 1); }
      ` });
      const format = 'rgba8unorm';
      const renderPipeline = device.createRenderPipeline({ layout: 'auto',
        vertex: { module: renderModule, entryPoint: 'vertex' },
        fragment: { module: renderModule, entryPoint: 'fragment', targets: [{ format }] } });
      const bundleEncoder = device.createRenderBundleEncoder({ colorFormats: [format] });
      bundleEncoder.setPipeline(renderPipeline);
      bundleEncoder.draw(3);
      const bundle = bundleEncoder.finish();
      const texture = device.createTexture({ format, size: [1, 1],
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const pixels = buffer(256, usage.COPY_DST | usage.MAP_READ);
      const occlusion = device.createQuerySet({ type: 'occlusion', count: 1 });
      querySets.push(occlusion);
      const renderEncoder = device.createCommandEncoder();
      const pass = renderEncoder.beginRenderPass({ occlusionQuerySet: occlusion,
        colorAttachments: [{ view: texture.createView(),
        loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
      pass.pushDebugGroup('bundle');
      pass.beginOcclusionQuery(0);
      pass.insertDebugMarker('sample draw');
      pass.executeBundles([bundle]);
      pass.endOcclusionQuery();
      pass.popDebugGroup();
      pass.end();
      renderEncoder.copyTextureToBuffer({ texture }, { buffer: pixels, bytesPerRow: 256 }, [1, 1]);
      const renderCommands = renderEncoder.finish();
      const renderRecording = runtime.getCommandRecording?.(renderCommands);
      const bundleRecording = runtime.getCommandRecording?.(bundle);
      device.queue.submit([renderCommands]);
      const rendered = await read(pixels);

      let trace = null;
      let direct = null;
      if (recording) {
        const { replayWebGpuCommandRecording } = await import(
          '/src/vendor/webgpu/shared/command-replay-webgpu.js');
        upload(11);
        device.queue.writeBuffer(pixels, 0, new Uint8Array(4));
        const nativeResource = resource => resource._native;
        native.queue.submit([replayWebGpuCommandRecording(native, recording, nativeResource)]);
        native.queue.submit([replayWebGpuCommandRecording(native, renderRecording, nativeResource)]);
        trace = {
          value: await read(first.readback),
          methods: recording.commands.map(command => command.method),
          renderMethods: renderRecording.commands.map(command => command.method),
          bundleMethods: bundleRecording.commands.map(command => command.method),
          rendered: await read(pixels),
          sealed: Object.isFrozen(recording) && Object.isFrozen(recording.commands),
          encoderLabel: recording.encoderDescriptor.label,
          finishLabel: recording.finishDescriptor.label,
        };
        if (nativeBatch) {
          const nativeCommands = createFawnCommandBackend(device);
          const malformed = await capture(() =>
            native.queue.fawnSubmitCommandBatch(new ArrayBuffer(24), []));
          await malformed.value;
          upload(13);
          const submitted = nativeCommands.submit(recording);
          upload(17);
          await submitted;
          direct = { malformed: malformed.error, value: await read(first.readback) };
          await nativeCommands.submit(recording);
          direct.nextValue = await read(first.readback);
          if (native.queue.fawnCommandBatchVersion === 2) {
            const textureEncoder = device.createCommandEncoder();
            const image = buffer(256, usage.COPY_DST | usage.MAP_READ);
            textureEncoder.copyTextureToBuffer({ texture },
              { buffer: image, bytesPerRow: 256 }, [1, 1]);
            const textureBatch = runtime.getCommandRecording(textureEncoder.finish());
            await nativeCommands.submit(textureBatch);
            direct.pixel = await read(image);
            const nativeRender = device.createCommandEncoder();
            const nativePass = nativeRender.beginRenderPass({ colorAttachments: [{
              view: texture.createView(), loadOp: 'clear', storeOp: 'store',
              clearValue: [0, 1, 1, 1],
            }] });
            nativePass.setPipeline(renderPipeline);
            nativePass.draw(3);
            nativePass.end();
            nativeRender.copyTextureToBuffer({ texture },
              { buffer: image, bytesPerRow: 256 }, [1, 1]);
            await nativeCommands.submit(runtime.getCommandRecording(nativeRender.finish()));
            direct.renderedPixel = await read(image);
            const occlusion = device.createQuerySet({ type: 'occlusion', count: 1 });
            try {
              const queryResult = buffer(8, usage.QUERY_RESOLVE | usage.COPY_SRC);
              const queryReadback = buffer(8, usage.COPY_DST | usage.MAP_READ);
              const bundled = device.createCommandEncoder();
              bundled.pushDebugGroup('bundle readback');
              const bundledPass = bundled.beginRenderPass({ occlusionQuerySet: occlusion,
                colorAttachments: [{ view: texture.createView(), loadOp: 'clear',
                  storeOp: 'store', clearValue: [0, 1, 1, 1] }] });
              bundledPass.beginOcclusionQuery(0);
              bundledPass.insertDebugMarker('sample draw');
              bundledPass.executeBundles([bundle]);
              bundledPass.endOcclusionQuery();
              bundledPass.end();
              bundled.resolveQuerySet(occlusion, 0, 1, queryResult, 0);
              bundled.copyBufferToBuffer(queryResult, 0, queryReadback, 0, 8);
              bundled.copyTextureToBuffer({ texture }, { buffer: image, bytesPerRow: 256 }, [1, 1]);
              bundled.popDebugGroup();
              await nativeCommands.submit(runtime.getCommandRecording(bundled.finish()));
              direct.bundledPixel = await read(image);
              direct.occlusionSamples = await read(queryReadback);
            } finally {
              occlusion.destroy();
            }
          }
        }
      }
      if (timestampQuery) {
        const timestamps = device.createQuerySet({ type: 'timestamp', count: 4 });
        querySets.push(timestamps);
        const queryResult = buffer(32, usage.QUERY_RESOLVE | usage.COPY_SRC);
        const queryReadback = buffer(32, usage.COPY_DST | usage.MAP_READ);
        const timed = device.createCommandEncoder();
        const timedCompute = timed.beginComputePass({ timestampWrites: { querySet: timestamps,
          beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } });
        timedCompute.setPipeline(pipeline);
        timedCompute.setBindGroup(0, bindings, [stride]);
        timedCompute.dispatchWorkgroups(1);
        timedCompute.end();
        const timedRender = timed.beginRenderPass({ colorAttachments: [{ view: texture.createView(),
          loadOp: 'load', storeOp: 'store' }], timestampWrites: { querySet: timestamps,
          beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 } });
        timedRender.setPipeline(renderPipeline);
        timedRender.draw(3);
        timedRender.end();
        timed.resolveQuerySet(timestamps, 0, 4, queryResult, 0);
        timed.copyBufferToBuffer(queryResult, 0, queryReadback, 0, 32);
        const commands = timed.finish();
        const verifyTimestamps = async () => {
          await queryReadback.mapAsync(GPUMapMode.READ);
          try {
            const [startCompute, endCompute, startRender, endRender] =
              new BigUint64Array(queryReadback.getMappedRange());
            if (!startCompute || !startRender || endCompute < startCompute || endRender < startRender) {
              throw Error(`Expected nonzero timestamps ordered within each pass, got ${[
                startCompute, endCompute, startRender, endRender,
              ]}`);
            }
          } finally { queryReadback.unmap(); }
        };
        device.queue.submit([commands]);
        await verifyTimestamps();
        if (nativeBatch && commandRecording && native.queue.fawnCommandBatchVersion === 2) {
          device.queue.writeBuffer(queryReadback, 0, new Uint8Array(32));
          await createFawnCommandBackend(device).submit(runtime.getCommandRecording(commands));
          await verifyTimestamps();
          direct.timestamps = true;
        }
      }
      const frontend = createBrowserCommandFrontend(device);
      const target = buffer(4, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
      const js = frontend.createCommandEncoder({ label: 'js-only-before-submit' });
      const compute = js.beginComputePass();
      compute.setPipeline(pipeline);
      compute.setBindGroup(0, bindings, [stride]);
      compute.dispatchWorkgroups(1);
      compute.end();
      js.copyBufferToBuffer(output, 0, target, 0, 4);
      const sealed = js.finish();
      upload(19);
      await frontend.submit(sealed);
      const frontendValues = [await read(target)];
      if (nativeBatch) {
        frontend.setRoute('fawn-batch');
        upload(23);
        await frontend.submit(sealed);
        frontendValues.push(await read(target));
        frontend.setRoute('webgpu');
        upload(29);
        await frontend.submit(sealed);
        frontendValues.push(await read(target));
      }
      texture.destroy();
      return { values, rendered, frontendValues, validation: [resubmission.error, staleCommands.error, destroyed.error,
        invalidRecord.error, invalidFinish.error, invalidSubmit.error], trace, direct, timestampQuery };
    } finally {
      for (const resource of querySets) resource.destroy();
      for (const resource of buffers) resource.destroy();
      device.destroy();
    }
  }, { commandRecording, nativeBatch });

  const baseline = await evaluate(false);
  assert.deepEqual(baseline.values, [15, 21]);
  assert.equal(baseline.rendered, 0xffff00ff);
  assert.deepEqual(baseline.frontendValues, nativeBatch ? [57, 69, 87] : [57]);
  assert.deepEqual(baseline.validation, [
    'GPUValidationError', null, 'GPUValidationError', null, 'GPUValidationError',
    'GPUValidationError',
  ]);
  assert.equal(baseline.trace, null);
  if (!baselineOnly) {
    const recorded = await evaluate(true);
    assert.deepEqual(recorded.values, baseline.values);
    assert.equal(recorded.rendered, baseline.rendered);
    assert.deepEqual(recorded.frontendValues, baseline.frontendValues);
    assert.deepEqual(recorded.validation, baseline.validation);
    assert.deepEqual(recorded.trace, {
      value: 33,
      methods: ['beginComputePass', 'setPipeline', 'setBindGroup', 'dispatchWorkgroups',
        'end', 'copyBufferToBuffer'],
      renderMethods: ['beginRenderPass', 'pushDebugGroup', 'beginOcclusionQuery', 'insertDebugMarker',
        'executeBundles', 'endOcclusionQuery', 'popDebugGroup', 'end', 'copyTextureToBuffer'],
      bundleMethods: ['setPipeline', 'draw'],
      rendered: baseline.rendered,
      sealed: true,
      encoderLabel: 'compute-and-copy',
      finishLabel: 'output-readback',
    });
    if (nativeBatch) {
      assert.deepEqual(recorded.direct, {
        malformed: 'GPUValidationError', value: 39, nextValue: 51,
        ...(expectedBatchVersion === 2 ? {
          pixel: baseline.rendered, renderedPixel: baseline.rendered,
          bundledPixel: baseline.rendered, occlusionSamples: 1,
          ...(recorded.timestampQuery ? { timestamps: true } : {}),
        } : {}),
      });
    }
  }
  assert.deepEqual(errors, []);
  console.log(`PASS: ${browser.version()} hardware WebGPU command ${baselineOnly ? 'baseline' : 'recording and replay'}, timestamp queries ${baseline.timestampQuery ? 'checked' : 'unavailable'}`);
} finally {
  await browser.close();
}
