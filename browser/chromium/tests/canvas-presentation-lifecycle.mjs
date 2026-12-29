// Browser boundary regression: real DOM/OffscreenCanvas WebGPU presentation and device lifecycle.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    browser: { type: 'string' },
    provider: { type: 'string' },
    'doe-library': { type: 'string' },
    out: { type: 'string' },
    'playwright-package': { type: 'string' },
    'expected-vendor': { type: 'string' },
    'require-gpu-compositing': { type: 'boolean', default: false },
  },
});

assert(values.browser && values.out, '--browser and --out are required');
assert(['dawn', 'doe', 'doe-disabled'].includes(values.provider),
  '--provider must be dawn, doe, or doe-disabled');
assert(values.provider === 'dawn' || values['doe-library'],
  '--doe-library is required for doe and doe-disabled');

const here = dirname(fileURLToPath(import.meta.url));
const playwrightPkg = values['playwright-package']
  ? resolve(values['playwright-package'])
  : resolve(here, '../package.json');
const { chromium } = createRequire(playwrightPkg)('playwright-core');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

const out = resolve(values.out);
await mkdir(out, { recursive: false });

const browserPath = await realpath(values.browser);
const runtimeMode = values.provider === 'dawn' ? 'dawn' : 'doe';
const args = [
  '--enable-unsafe-webgpu',
  '--ignore-gpu-blocklist',
  '--enable-logging=stderr',
  '--v=0',
  '--vmodule=webgpu_decoder_impl=1',
  `--use-webgpu-runtime=${runtimeMode}`,
];

const result = {
  schemaVersion: 1,
  reportKind: 'chromium-canvas-presentation-lifecycle',
  claimStatus: 'diagnostic',
  requestedProvider: values.provider,
  runtimeMode,
  expectedVendor: values['expected-vendor'] ?? null,
  requireGpuCompositing: Boolean(values['require-gpu-compositing']),
  pageRuntimeOwnershipVerified: false,
  browserPath,
  args,
  browserSha256: digest(await readFile(browserPath)),
  chromeDllPath: null,
  chromeDllSha256: null,
  harnessSha256: digest(await readFile(fileURLToPath(import.meta.url))),
  passed: false,
};

if (values['doe-library']) {
  const path = await realpath(values['doe-library']);
  result.library = { path, sha256: digest(await readFile(path)) };
  args.push(`--doe-webgpu-library-path=${path}`);
}
if (values.provider === 'doe-disabled') {
  args.push('--disable-webgpu-doe');
}

const EXPECTED_PRIMARY = {
  tl: [255, 0, 0, 255],
  tr: [0, 255, 0, 255],
  bl: [0, 0, 255, 255],
  br: [255, 255, 0, 255],
};
const EXPECTED_ALTERNATE = {
  tl: [0, 255, 255, 255],
  tr: [255, 0, 255, 255],
  bl: [255, 255, 255, 255],
  br: [255, 0, 0, 255],
};
const toExpectedRawBytes = (quads, format) => {
  if (format !== 'bgra8unorm') return quads;
  const swap = ([r, g, b, a]) => [b, g, r, a];
  return { tl: swap(quads.tl), tr: swap(quads.tr), bl: swap(quads.bl), br: swap(quads.br) };
};

let browser;
try {
  browser = await chromium.launch({
    executablePath: browserPath,
    headless: true,
    chromiumSandbox: true,
    ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
    args,
  });
  result.browserVersion = browser.version();
  const chromeDllCandidate = resolve(dirname(browserPath), result.browserVersion, 'chrome.dll');
  if (existsSync(chromeDllCandidate)) {
    result.chromeDllPath = chromeDllCandidate;
    result.chromeDllSha256 = digest(await readFile(chromeDllCandidate));
  }

  const cdp = await browser.newBrowserCDPSession();
  result.actualCommandLine = await cdp.send('Browser.getBrowserCommandLine');
  result.systemInfo = await cdp.send('SystemInfo.getInfo');

  const gpuDevices = result.systemInfo?.gpu?.devices ?? [];
  const glRenderer = String(result.systemInfo?.gpu?.auxAttributes?.glRenderer ?? '');
  assert(!gpuDevices.some(device => /swiftshader|llvmpipe|software/i.test(JSON.stringify(device))),
    'Software GPU device rejected');
  assert(!/swiftshader|llvmpipe|software|microsoft basic render|warp/i.test(glRenderer),
    `Software GL renderer rejected: ${glRenderer}`);
  if (gpuDevices.length > 0) {
    assert.notEqual(gpuDevices[0].vendorId, 0x1414, 'Primary WARP adapter rejected');
  }

  const page = await browser.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', err => pageErrors.push(String(err)));
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  // A loopback origin is required for WebGPU. No application or network resources are loaded.
  await page.route('http://127.0.0.1/**', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><body></body></html>',
  }));
  await page.goto('http://127.0.0.1/canvas-presentation-lifecycle');

  const systemInfoAfterGoto = await cdp.send('SystemInfo.getInfo');
  result.compositorEnvironment = {
    gpuCompositingBeforeGoto: result.systemInfo?.gpu?.featureStatus?.gpu_compositing ?? null,
    gpuCompositingAfterGoto: systemInfoAfterGoto?.gpu?.featureStatus?.gpu_compositing ?? null,
    skiaBackendTypeAfterGoto: systemInfoAfterGoto?.gpu?.auxAttributes?.skiaBackendType ?? null,
    processCrashCountBeforeGoto: result.systemInfo?.gpu?.auxAttributes?.processCrashCount ?? null,
    processCrashCountAfterGoto: systemInfoAfterGoto?.gpu?.auxAttributes?.processCrashCount ?? null,
  };
  const gpuCompositingActive = result.compositorEnvironment.gpuCompositingAfterGoto === 'enabled';
  if (values['require-gpu-compositing']) {
    assert.equal(gpuCompositingActive, true,
      `--require-gpu-compositing failed: gpuCompositingAfterGoto=${result.compositorEnvironment.gpuCompositingAfterGoto} (crashes=${result.compositorEnvironment.processCrashCountAfterGoto})`);
  }

  if (values.provider === 'doe-disabled') {
    result.controls = await page.evaluate(async () => {
      const bounded = async promise => {
        let timer;
        try {
          return await Promise.race([promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('GPU completion unknown after 5000 ms')), 5000);
          })]);
        } finally { clearTimeout(timer); }
      };
      const webgpuAvailable = Boolean(navigator.gpu);
      const adapter = webgpuAvailable ? await bounded(navigator.gpu.requestAdapter()) : null;
      return {
        webgpuAvailable,
        adapterAvailable: Boolean(adapter),
        adapterInfo: adapter ? {
          vendor: adapter.info?.vendor ?? '',
          architecture: adapter.info?.architecture ?? '',
          device: adapter.info?.device ?? '',
          description: adapter.info?.description ?? '',
        } : null,
      };
    });
    assert.equal(result.controls.webgpuAvailable, true, 'navigator.gpu must be defined');
    assert.equal(result.controls.adapterAvailable, false,
      `--disable-webgpu-doe must fail closed without falling back to Dawn: ${JSON.stringify(result.controls)}`);
    result.pageErrors = pageErrors;
    result.consoleErrors = consoleErrors;
    result.passed = true;
  } else {
    result.controls = await page.evaluate(async () => {
      const bounded = async (promise, label = 'GPU operation', timeoutMs = 5000) => {
        let timer;
        try {
          return await Promise.race([promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error(`${label} timed out after ${timeoutMs} ms`)), timeoutMs);
          })]);
        } finally { clearTimeout(timer); }
      };
      const nextFrame = () => bounded(new Promise(resolve => requestAnimationFrame(resolve)), 'requestAnimationFrame');

      const adapter = await bounded(navigator.gpu.requestAdapter(), 'requestAdapter');
      if (!adapter) throw Error('Adapter unavailable');
      const adapterInfo = {
        vendor: adapter.info?.vendor ?? '',
        architecture: adapter.info?.architecture ?? '',
        device: adapter.info?.device ?? '',
        description: adapter.info?.description ?? '',
        subgroupMinSize: adapter.info?.subgroupMinSize ?? null,
        subgroupMaxSize: adapter.info?.subgroupMaxSize ?? null,
        isFallbackAdapter: Boolean(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter ?? false),
      };
      const preferredCanvasFormat = navigator.gpu.getPreferredCanvasFormat();

      const quadShaderSource = `
        struct VsOut {
          @builtin(position) pos: vec4f,
          @location(0) uv: vec2f,
        };
        @vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
          let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
          let y = f32(i & 2u) * 2.0 - 1.0;
          var out: VsOut;
          out.pos = vec4f(x, y, 0.0, 1.0);
          out.uv = vec2f(x * 0.5 + 0.5, 0.5 - y * 0.5);
          return out;
        }
        @fragment fn fsPrimary(in: VsOut) -> @location(0) vec4f {
          if (in.uv.y < 0.5) {
            return select(vec4f(0.0, 1.0, 0.0, 1.0), vec4f(1.0, 0.0, 0.0, 1.0), in.uv.x < 0.5);
          }
          return select(vec4f(1.0, 1.0, 0.0, 1.0), vec4f(0.0, 0.0, 1.0, 1.0), in.uv.x < 0.5);
        }
        @fragment fn fsAlternate(in: VsOut) -> @location(0) vec4f {
          if (in.uv.y < 0.5) {
            return select(vec4f(1.0, 0.0, 1.0, 1.0), vec4f(0.0, 1.0, 1.0, 1.0), in.uv.x < 0.5);
          }
          return select(vec4f(1.0, 0.0, 0.0, 1.0), vec4f(1.0, 1.0, 1.0, 1.0), in.uv.x < 0.5);
        }
      `;

      const sampleQuadrants2D = (source, width, height) => {
        const scratch = document.createElement('canvas');
        scratch.width = width;
        scratch.height = height;
        const ctx2d = scratch.getContext('2d', { willReadFrequently: true });
        if (!ctx2d) throw Error('2D readback canvas unavailable');
        ctx2d.clearRect(0, 0, width, height);
        ctx2d.drawImage(source, 0, 0, width, height);
        const img = ctx2d.getImageData(0, 0, width, height);
        const px = (x, y) => {
          const offset = (y * width + x) * 4;
          return [...img.data.slice(offset, offset + 4)];
        };
        const x0 = Math.floor(width / 4);
        const x1 = Math.floor((width * 3) / 4);
        const y0 = Math.floor(height / 4);
        const y1 = Math.floor((height * 3) / 4);
        return {
          tl: px(x0, y0),
          tr: px(x1, y0),
          bl: px(x0, y1),
          br: px(x1, y1),
        };
      };

      const decodeDataUrlQuadrants = async (dataUrl, width, height) => {
        const img = new Image();
        img.src = dataUrl;
        await bounded(img.decode(), 'Image.decode(toDataURL)');
        return sampleQuadrants2D(img, width, height);
      };

      const makeQuadPipelines = (dev, format) => {
        const module = dev.createShaderModule({ code: quadShaderSource });
        return {
          primary: dev.createRenderPipeline({
            layout: 'auto',
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fsPrimary', targets: [{ format }] },
          }),
          alternate: dev.createRenderPipeline({
            layout: 'auto',
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fsAlternate', targets: [{ format }] },
          }),
        };
      };

      const renderToDomCanvas = async (dev, canvas, ctx, pipeline, { readbackRaw = false } = {}) => {
        const texture = ctx.getCurrentTexture();
        const encoder = dev.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [{
            view: texture.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0, 0, 0, 1],
          }],
        });
        pass.setPipeline(pipeline);
        pass.draw(3);
        pass.end();

        let staging = null;
        let bytesPerRow = 0;
        if (readbackRaw) {
          bytesPerRow = Math.ceil((texture.width * 4) / 256) * 256;
          staging = dev.createBuffer({
            size: bytesPerRow * texture.height,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          });
          encoder.copyTextureToBuffer(
            { texture },
            { buffer: staging, bytesPerRow },
            [texture.width, texture.height],
          );
        }

        dev.queue.submit([encoder.finish()]);
        // Capture both DOM presentation paths synchronously in the same task before FinalizeFrame:
        // 1. toDataURL() (works under both GPU-composited and software-composited headless sessions)
        // 2. drawImage(canvas) (requires GPU compositing / SharedGpuContext)
        const dataUrl = canvas.toDataURL('image/png');
        const drawImagePixels = sampleQuadrants2D(canvas, texture.width, texture.height);
        await bounded(dev.queue.onSubmittedWorkDone(), 'onSubmittedWorkDone');
        const toDataUrlPixels = await decodeDataUrlQuadrants(dataUrl, texture.width, texture.height);

        let rawQuadrants = null;
        if (staging) {
          try {
            await bounded(staging.mapAsync(GPUMapMode.READ), 'staging.mapAsync');
            const data = new Uint8Array(staging.getMappedRange());
            const px = (x, y) => {
              const offset = y * bytesPerRow + x * 4;
              return [...data.slice(offset, offset + 4)];
            };
            const x0 = Math.floor(texture.width / 4);
            const x1 = Math.floor((texture.width * 3) / 4);
            const y0 = Math.floor(texture.height / 4);
            const y1 = Math.floor((texture.height * 3) / 4);
            rawQuadrants = {
              tl: px(x0, y0),
              tr: px(x1, y0),
              bl: px(x0, y1),
              br: px(x1, y1),
            };
            staging.unmap();
          } finally {
            staging.destroy();
          }
        }
        return {
          width: texture.width,
          height: texture.height,
          format: texture.format,
          toDataUrlPixels,
          drawImagePixels,
          rawQuadrants,
        };
      };

      const runComputeCheck = async (dev, inputValue) => {
        const shader = dev.createShaderModule({
          code: `
            @group(0) @binding(0) var<storage, read_write> data: array<u32>;
            @compute @workgroup_size(1) fn main() {
              data[0] = data[0] + 41u;
            }
          `,
        });
        const pipeline = dev.createComputePipeline({
          layout: 'auto',
          compute: { module: shader, entryPoint: 'main' },
        });
        const storage = dev.createBuffer({
          size: 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
        });
        const readback = dev.createBuffer({
          size: 4,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        try {
          dev.queue.writeBuffer(storage, 0, new Uint32Array([inputValue]));
          const bindGroup = dev.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: storage } }],
          });
          const encoder = dev.createCommandEncoder();
          const pass = encoder.beginComputePass();
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bindGroup);
          pass.dispatchWorkgroups(1);
          pass.end();
          encoder.copyBufferToBuffer(storage, 0, readback, 0, 4);
          dev.queue.submit([encoder.finish()]);
          await bounded(dev.queue.onSubmittedWorkDone(), 'compute onSubmittedWorkDone');
          await bounded(readback.mapAsync(GPUMapMode.READ), 'compute readback.mapAsync');
          const value = new Uint32Array(readback.getMappedRange())[0];
          readback.unmap();
          return value;
        } finally {
          storage.destroy();
          readback.destroy();
        }
      };

      const primaryDevice = await bounded(adapter.requestDevice(), 'primary requestDevice');
      const primaryErrors = [];
      primaryDevice.addEventListener('uncapturederror', e => primaryErrors.push(e.error?.message ?? String(e.error)));

      const domCanvasResults = [];
      for (const format of ['bgra8unorm', 'rgba8unorm']) {
        const pipelines = makeQuadPipelines(primaryDevice, format);
        const canvas = document.createElement('canvas');
        canvas.width = 16;
        canvas.height = 16;
        document.body.appendChild(canvas);
        const ctx = canvas.getContext('webgpu');
        if (!ctx) throw Error(`webgpu context unavailable for ${format}`);

        // 1. Pure RENDER_ATTACHMENT presentation (no COPY_SRC).
        ctx.configure({
          device: primaryDevice,
          format,
          alphaMode: 'opaque',
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const initial = await renderToDomCanvas(primaryDevice, canvas, ctx, pipelines.primary);

        // 2. Resize + reconfigure to 32x24 with COPY_SRC direct GPU readback cross-check.
        canvas.width = 32;
        canvas.height = 24;
        ctx.configure({
          device: primaryDevice,
          format,
          alphaMode: 'opaque',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
        const resized = await renderToDomCanvas(primaryDevice, canvas, ctx, pipelines.alternate, {
          readbackRaw: true,
        });

        // 3. unconfigure() -> getCurrentTexture() throws -> reconfigure(premultiplied) recovers.
        ctx.unconfigure();
        let unconfigureError = null;
        try {
          ctx.getCurrentTexture();
        } catch (err) {
          unconfigureError = { name: err?.name ?? null, message: err?.message ?? String(err) };
        }
        canvas.width = 16;
        canvas.height = 16;
        ctx.configure({
          device: primaryDevice,
          format,
          alphaMode: 'premultiplied',
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const reconfigured = await renderToDomCanvas(primaryDevice, canvas, ctx, pipelines.primary);

        ctx.unconfigure();
        canvas.remove();
        domCanvasResults.push({
          format,
          initial,
          resized,
          unconfigureError,
          reconfigured,
        });
      }

      // 4. Multi-frame rAF presentation lifecycle on preferred format (kept mounted for compositor screenshot).
      const rafCanvas = document.createElement('canvas');
      rafCanvas.id = 'raf-canvas';
      rafCanvas.width = 64;
      rafCanvas.height = 64;
      rafCanvas.style.cssText = 'position:fixed;left:0;top:0;width:64px;height:64px;image-rendering:pixelated;';
      document.body.appendChild(rafCanvas);
      const rafCtx = rafCanvas.getContext('webgpu');
      const rafPipelines = makeQuadPipelines(primaryDevice, preferredCanvasFormat);
      rafCtx.configure({
        device: primaryDevice,
        format: preferredCanvasFormat,
        alphaMode: 'opaque',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      await nextFrame();
      const rafFrame1 = await renderToDomCanvas(primaryDevice, rafCanvas, rafCtx, rafPipelines.primary);
      await nextFrame();
      const rafFrame2 = await renderToDomCanvas(primaryDevice, rafCanvas, rafCtx, rafPipelines.alternate);
      await nextFrame();

      // 5. OffscreenCanvas presentation via transferToImageBitmap().
      const offscreen = new OffscreenCanvas(16, 16);
      const offCtx = offscreen.getContext('webgpu');
      if (!offCtx) throw Error('OffscreenCanvas webgpu context unavailable');
      offCtx.configure({
        device: primaryDevice,
        format: preferredCanvasFormat,
        alphaMode: 'opaque',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const offTex = offCtx.getCurrentTexture();
      const offEnc = primaryDevice.createCommandEncoder();
      const offPass = offEnc.beginRenderPass({
        colorAttachments: [{
          view: offTex.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: [0, 0, 0, 1],
        }],
      });
      offPass.setPipeline(rafPipelines.primary);
      offPass.draw(3);
      offPass.end();
      primaryDevice.queue.submit([offEnc.finish()]);
      await bounded(primaryDevice.queue.onSubmittedWorkDone(), 'offscreen onSubmittedWorkDone');
      const bitmap = offscreen.transferToImageBitmap();
      const offBitmapSize = { width: bitmap.width, height: bitmap.height };
      const offPixels = sampleQuadrants2D(bitmap, bitmap.width, bitmap.height);
      bitmap.close();
      offCtx.unconfigure();

      // 6. device.destroy() -> device.lost, pending mapAsync abort, post-destroy rejection, fresh-device recovery.
      // Per WebGPU spec, each GPUAdapter is consumed by requestDevice(), so acquire fresh adapters.
      const probeAdapter = await bounded(navigator.gpu.requestAdapter(), 'probe requestAdapter');
      if (!probeAdapter) throw Error('Probe adapter unavailable');
      const probeDevice = await bounded(probeAdapter.requestDevice(), 'probe requestDevice');
      const probeErrors = [];
      probeDevice.addEventListener('uncapturederror', e => probeErrors.push(e.error?.message ?? String(e.error)));
      const probeComputeBeforeDestroy = await runComputeCheck(probeDevice, 1);

      const pendingSrc = probeDevice.createBuffer({
        size: 256,
        usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
      });
      const pendingDst = probeDevice.createBuffer({
        size: 256,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      probeDevice.queue.writeBuffer(pendingSrc, 0, new Uint32Array(64).fill(7));
      const pendingEnc = probeDevice.createCommandEncoder();
      pendingEnc.copyBufferToBuffer(pendingSrc, 0, pendingDst, 0, 256);
      probeDevice.queue.submit([pendingEnc.finish()]);

      const pendingMapPromise = pendingDst.mapAsync(GPUMapMode.READ).then(
        () => ({ settled: 'resolved', name: null, message: null }),
        err => ({ settled: 'rejected', name: err?.name ?? null, message: err?.message ?? String(err) }),
      );
      probeDevice.destroy();
      const probeLost = await bounded(probeDevice.lost, 'probeDevice.lost');
      const pendingMapOutcome = await bounded(pendingMapPromise, 'pending mapAsync after destroy');

      const postDestroyBuf = probeDevice.createBuffer({
        size: 256,
        usage: GPUBufferUsage.MAP_READ,
      });
      const postDestroyMapOutcome = await bounded(
        postDestroyBuf.mapAsync(GPUMapMode.READ).then(
          () => ({ settled: 'resolved', name: null, message: null }),
          err => ({ settled: 'rejected', name: err?.name ?? null, message: err?.message ?? String(err) }),
        ),
        'post-destroy mapAsync',
      );
      pendingSrc.destroy();
      pendingDst.destroy();
      postDestroyBuf.destroy();

      // Fresh device recovery: compute + DOM canvas presentation.
      const recoveryAdapter = await bounded(navigator.gpu.requestAdapter(), 'recovery requestAdapter');
      if (!recoveryAdapter) throw Error('Recovery adapter unavailable');
      const recoveryDevice = await bounded(recoveryAdapter.requestDevice(), 'recovery requestDevice');
      const recoveryErrors = [];
      recoveryDevice.addEventListener('uncapturederror', e => recoveryErrors.push(e.error?.message ?? String(e.error)));
      const recoveryCompute = await runComputeCheck(recoveryDevice, 100);
      const recoveryCanvas = document.createElement('canvas');
      recoveryCanvas.width = 16;
      recoveryCanvas.height = 16;
      document.body.appendChild(recoveryCanvas);
      const recoveryCtx = recoveryCanvas.getContext('webgpu');
      const recoveryPipelines = makeQuadPipelines(recoveryDevice, preferredCanvasFormat);
      recoveryCtx.configure({
        device: recoveryDevice,
        format: preferredCanvasFormat,
        alphaMode: 'opaque',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const recoveryCanvasResult = await renderToDomCanvas(
        recoveryDevice, recoveryCanvas, recoveryCtx, recoveryPipelines.alternate,
      );
      recoveryCtx.unconfigure();
      recoveryCanvas.remove();

      recoveryDevice.destroy();
      const recoveryLost = await bounded(recoveryDevice.lost, 'recoveryDevice.lost');

      window.__finishPrimaryDevice = async () => {
        rafCtx.unconfigure();
        rafCanvas.remove();
        primaryDevice.destroy();
        const lost = await bounded(primaryDevice.lost, 'primaryDevice.lost');
        return { reason: lost.reason, message: lost.message };
      };

      return {
        adapterInfo,
        preferredCanvasFormat,
        domCanvasResults,
        rafPresentation: {
          format: preferredCanvasFormat,
          frame1ToDataUrlPixels: rafFrame1.toDataUrlPixels,
          frame1DrawImagePixels: rafFrame1.drawImagePixels,
          frame2ToDataUrlPixels: rafFrame2.toDataUrlPixels,
          frame2DrawImagePixels: rafFrame2.drawImagePixels,
        },
        offscreenPresentation: {
          format: preferredCanvasFormat,
          textureMeta: { width: offTex.width, height: offTex.height, format: offTex.format },
          bitmapSize: offBitmapSize,
          pixels: offPixels,
        },
        lifecycle: {
          probeComputeBeforeDestroy,
          probeLost: { reason: probeLost.reason, message: probeLost.message },
          pendingMapOutcome,
          postDestroyMapOutcome,
          probeErrors,
          recoveryCompute,
          recoveryCanvasToDataUrlPixels: recoveryCanvasResult.toDataUrlPixels,
          recoveryCanvasDrawImagePixels: recoveryCanvasResult.drawImagePixels,
          recoveryErrors,
          recoveryLost: { reason: recoveryLost.reason, message: recoveryLost.message },
          primaryLost: null,
        },
        primaryErrors,
      };
    });

    const compositorPng = await page.locator('#raf-canvas').screenshot();
    result.controls.rafPresentation.compositorPixels = await page.evaluate(async pngBase64 => {
      const bin = atob(pngBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const scratch = document.createElement('canvas');
      scratch.width = bitmap.width;
      scratch.height = bitmap.height;
      const ctx2d = scratch.getContext('2d', { willReadFrequently: true });
      ctx2d.drawImage(bitmap, 0, 0);
      const img = ctx2d.getImageData(0, 0, bitmap.width, bitmap.height);
      const px = (x, y) => {
        const offset = (y * bitmap.width + x) * 4;
        return [...img.data.slice(offset, offset + 4)];
      };
      const quads = {
        width: bitmap.width,
        height: bitmap.height,
        tl: px(Math.floor(bitmap.width / 4), Math.floor(bitmap.height / 4)),
        tr: px(Math.floor((bitmap.width * 3) / 4), Math.floor(bitmap.height / 4)),
        bl: px(Math.floor(bitmap.width / 4), Math.floor((bitmap.height * 3) / 4)),
        br: px(Math.floor((bitmap.width * 3) / 4), Math.floor((bitmap.height * 3) / 4)),
      };
      bitmap.close();
      return quads;
    }, compositorPng.toString('base64'));
    result.controls.lifecycle.primaryLost = await page.evaluate(() => window.__finishPrimaryDevice());

    const { adapterInfo, domCanvasResults, rafPresentation, offscreenPresentation, lifecycle, primaryErrors } = result.controls;
    assert.equal(adapterInfo.isFallbackAdapter, false, 'Fallback WebGPU adapter rejected');
    assert(!/(swiftshader|llvmpipe|software|warp|basic render|microsoft)/i.test(JSON.stringify(adapterInfo)),
      `Software WebGPU adapter rejected: ${JSON.stringify(adapterInfo)}`);
    if (values['expected-vendor']) {
      assert.equal(adapterInfo.vendor.toLowerCase(), values['expected-vendor'].toLowerCase(),
        `Expected adapter vendor ${values['expected-vendor']}, got ${adapterInfo.vendor}`);
    }

    assert.deepEqual(primaryErrors, [], `Primary device uncaptured errors: ${JSON.stringify(primaryErrors)}`);
    assert.deepEqual(lifecycle.recoveryErrors, [],
      `Recovery device uncaptured errors: ${JSON.stringify(lifecycle.recoveryErrors)}`);
    assert.deepEqual(pageErrors, [], `Page errors: ${JSON.stringify(pageErrors)}`);

    for (const row of domCanvasResults) {
      assert.equal(row.initial.width, 16);
      assert.equal(row.initial.height, 16);
      assert.equal(row.initial.format, row.format);
      assert.deepEqual(row.initial.toDataUrlPixels, EXPECTED_PRIMARY,
        `${row.format} initial toDataURL() presentation mismatch`);
      if (gpuCompositingActive) {
        assert.deepEqual(row.initial.drawImagePixels, EXPECTED_PRIMARY,
          `${row.format} initial drawImage() presentation mismatch`);
      }

      assert.equal(row.resized.width, 32);
      assert.equal(row.resized.height, 24);
      assert.equal(row.resized.format, row.format);
      assert.deepEqual(row.resized.toDataUrlPixels, EXPECTED_ALTERNATE,
        `${row.format} resized toDataURL() presentation mismatch`);
      if (gpuCompositingActive) {
        assert.deepEqual(row.resized.drawImagePixels, EXPECTED_ALTERNATE,
          `${row.format} resized drawImage() presentation mismatch`);
      }
      assert.deepEqual(row.resized.rawQuadrants, toExpectedRawBytes(EXPECTED_ALTERNATE, row.format),
        `${row.format} direct GPU raw texture byte layout mismatch`);

      assert(row.unconfigureError !== null, `${row.format} getCurrentTexture() must throw after unconfigure()`);
      assert.equal(row.unconfigureError.name, 'InvalidStateError',
        `${row.format} unconfigure() error name mismatch: ${JSON.stringify(row.unconfigureError)}`);

      assert.equal(row.reconfigured.width, 16);
      assert.equal(row.reconfigured.height, 16);
      assert.equal(row.reconfigured.format, row.format);
      assert.deepEqual(row.reconfigured.toDataUrlPixels, EXPECTED_PRIMARY,
        `${row.format} reconfigured toDataURL() presentation mismatch`);
      if (gpuCompositingActive) {
        assert.deepEqual(row.reconfigured.drawImagePixels, EXPECTED_PRIMARY,
          `${row.format} reconfigured drawImage() presentation mismatch`);
      }
    }

    assert.deepEqual(rafPresentation.frame1ToDataUrlPixels, EXPECTED_PRIMARY, 'rAF frame 1 toDataURL() mismatch');
    assert.deepEqual(rafPresentation.frame2ToDataUrlPixels, EXPECTED_ALTERNATE, 'rAF frame 2 toDataURL() mismatch');
    if (gpuCompositingActive) {
      assert.deepEqual(rafPresentation.frame1DrawImagePixels, EXPECTED_PRIMARY, 'rAF frame 1 drawImage() mismatch');
      assert.deepEqual(rafPresentation.frame2DrawImagePixels, EXPECTED_ALTERNATE, 'rAF frame 2 drawImage() mismatch');
      assert.deepEqual({
        tl: rafPresentation.compositorPixels.tl,
        tr: rafPresentation.compositorPixels.tr,
        bl: rafPresentation.compositorPixels.bl,
        br: rafPresentation.compositorPixels.br,
      }, EXPECTED_ALTERNATE, 'rAF compositor screenshot presentation mismatch');
    }

    assert.deepEqual(offscreenPresentation.bitmapSize, { width: 16, height: 16 });
    assert.deepEqual(offscreenPresentation.pixels, EXPECTED_PRIMARY, 'OffscreenCanvas presentation mismatch');

    assert.equal(lifecycle.probeComputeBeforeDestroy, 42);
    assert.equal(lifecycle.probeLost.reason, 'destroyed');
    assert.equal(lifecycle.pendingMapOutcome.settled, 'rejected',
      `Pending mapAsync after immediate destroy must reject: ${JSON.stringify(lifecycle.pendingMapOutcome)}`);
    assert.equal(lifecycle.postDestroyMapOutcome.settled, 'rejected',
      `Post-destroy mapAsync must reject: ${JSON.stringify(lifecycle.postDestroyMapOutcome)}`);
    assert.equal(lifecycle.recoveryCompute, 141);
    assert.deepEqual(lifecycle.recoveryCanvasToDataUrlPixels, EXPECTED_ALTERNATE,
      'Recovery device canvas toDataURL() mismatch');
    if (gpuCompositingActive) {
      assert.deepEqual(lifecycle.recoveryCanvasDrawImagePixels, EXPECTED_ALTERNATE,
        'Recovery device canvas drawImage() mismatch');
    }
    assert.equal(lifecycle.recoveryLost.reason, 'destroyed');
    assert.equal(lifecycle.primaryLost.reason, 'destroyed');

    result.pageErrors = pageErrors;
    result.consoleErrors = consoleErrors;
    result.passed = true;
  }
} catch (error) {
  result.failure = { message: error.message, stack: error.stack };
  process.exitCode = 1;
} finally {
  await browser?.close();
  result.browserClosed = browser ? !browser.isConnected() : null;
  await writeFile(resolve(out, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({
    provider: values.provider,
    passed: result.passed,
    gpuCompositingAfterGoto: result.compositorEnvironment?.gpuCompositingAfterGoto ?? null,
    out,
    failure: result.failure?.message ?? null,
  }));
}
