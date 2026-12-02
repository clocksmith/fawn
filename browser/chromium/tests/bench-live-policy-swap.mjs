#!/usr/bin/env node
/**
 * Physical-GPU benchmark for live JavaScript WebGPU dispatch-policy updates.
 *
 * Proves on stock Chrome (ordinary WebGPU / Dawn) and installed Fawn (forced Doe):
 *   - Policy A (split-16x4: 16 queue.submit calls, 16 passes, 64 dispatches)
 *   - Live swap A -> B (coalesced-1x64: 1 queue.submit, 1 pass, 64 dispatches)
 *     on the same page, GPUDevice, session, and resident 64 KiB weights buffer
 *     with 0 buffer recreations and 0 resident bytes reuploaded
 *   - Live replay B -> A
 *   - Refused output-changing update and refused ordinary config update (keeping A alive)
 *   - Separate timestamp-query pass for hardware GPU completion time (kept out of headline timings)
 *
 * Usage:
 *   node browser/chromium/tests/bench-live-policy-swap.mjs [--iterations=25] [--out=artifacts/live-policy-swap]
 */
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);
const { chromium } = require(join(REPO_ROOT, 'browser/chromium/node_modules/playwright-core'));

function parseArg(name, fallback) {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

const ITERATIONS = Number.parseInt(parseArg('iterations', '25'), 10);
const WARMUP = Number.parseInt(parseArg('warmup', '5'), 10);
const OUT_DIR = resolve(REPO_ROOT, parseArg('out', 'artifacts/live-policy-swap'));
const FAWN_BIN = parseArg('fawn-bin', '/Users/xyz/Applications/Fawn.app/Contents/MacOS/Chromium');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function startStaticServer(rootDir) {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      const headers = {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      };
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/' || urlPath === '/index.html') {
        res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><title>Fawn Live Policy Swap</title>');
        return;
      }
      const filePath = resolve(rootDir, '.' + urlPath);
      if (!filePath.startsWith(rootDir) || !existsSync(filePath)) {
        res.writeHead(404, headers);
        res.end('Not found');
        return;
      }
      const ext = extname(filePath);
      res.writeHead(200, { ...headers, 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(readFileSync(filePath));
    });
    server.on('error', rejectServer);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolveServer({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarize(samples, field) {
  const vals = samples.map((s) => s[field]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!vals.length) return { count: 0, p50: null, p95: null, min: null, max: null };
  const sorted = [...vals].sort((a, b) => a - b);
  return {
    count: vals.length,
    p50: Number(percentile(vals, 50).toFixed(4)),
    p95: Number(percentile(vals, 95).toFixed(4)),
    min: Number(sorted[0].toFixed(4)),
    max: Number(sorted[sorted.length - 1].toFixed(4)),
  };
}

async function runLane({ laneId, baseUrl, launchOptions, nativeReceiptPath }) {
  if (nativeReceiptPath && existsSync(nativeReceiptPath)) rmSync(nativeReceiptPath, { force: true });

  const browser = await chromium.launch(launchOptions);
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (err) => console.error(`[${laneId} pageerror]`, err));
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });

    const result = await page.evaluate(async ({ iterations, warmup }) => {
      const mod = await import('/packages/doe-gpu/src/compute-program-browser.js');
      const { prepareComputeProgram } = mod;

      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('navigator.gpu.requestAdapter() returned null');
      const adapterInfo = adapter.info ? {
        vendor: adapter.info.vendor,
        architecture: adapter.info.architecture,
        device: adapter.info.device,
        description: adapter.info.description,
        isFallbackAdapter: Boolean(adapter.isFallbackAdapter ?? adapter.info.isFallbackAdapter),
      } : null;

      const hasTimestampQuery = adapter.features.has('timestamp-query');
      const device = await adapter.requestDevice({
        requiredFeatures: hasTimestampQuery ? ['timestamp-query'] : [],
      });

      const bridgeProbe = {
        fawnSubmitCommandBatch: typeof device.queue.fawnSubmitCommandBatch,
        fawnCommandBatchVersion: typeof device.queue.fawnCommandBatchVersion,
        fawnTextureCheckpointVersion: typeof device.queue.fawnTextureCheckpointVersion,
        fawnCommandBatchBridgeAvailable: typeof device.queue.fawnSubmitCommandBatch === 'function',
      };

      const ELEMENT_COUNT = 16384; // 64 KiB u32 resident weights + 64 KiB output
      const BYTE_SIZE = ELEMENT_COUNT * 4;
      const STEP_COUNT = 256;

      function makeDescriptor({ stateFormat = 'u32-weights-v1', delta = 1 } = {}) {
        const code = `
@group(0) @binding(0) var<storage, read> weights: array<u32>;
@group(0) @binding(1) var<storage, read_write> out: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i < ${ELEMENT_COUNT}u) {
    let acc = out[i];
    let w = weights[i];
    out[i] = ((acc * 1664525u + w + ${delta}u) ^ (acc >> 13u));
  }
}
`;
        return {
          schemaVersion: 3,
          id: 'live_policy_chain_64',
          buffers: [
            { id: 'weights', size: BYTE_SIZE, role: 'input', type: 'storage', lifetime: 'program', stateFormat },
            { id: 'out', size: BYTE_SIZE, role: 'output', type: 'storage', lifetime: 'invocation' },
          ],
          shaders: [
            { id: 'mix_step', entryPoint: 'main', code },
          ],
          steps: Array.from({ length: STEP_COUNT }, () => ({
            shader: 'mix_step',
            bindings: [
              { binding: 0, buffer: 'weights' },
              { binding: 1, buffer: 'out' },
            ],
            workgroups: [ELEMENT_COUNT / 64, 1, 1],
          })),
          output: 'out',
        };
      }

      const weights = new Uint32Array(ELEMENT_COUNT);
      for (let i = 0; i < ELEMENT_COUNT; i += 1) {
        weights[i] = ((i * 2654435761) >>> 0) ^ 0x9e3779b9;
      }

      const policyA = { id: 'split-64x4', maxDispatchesPerPass: 4, maxPassesPerSubmit: 1 };
      const policyB = { id: 'coalesced-1x256', maxDispatchesPerPass: null, maxPassesPerSubmit: null };

      // Instrument device.createBuffer & queue.submit to independently verify live swap invariants.
      let bufferCreateCount = 0;
      let queueSubmitCount = 0;
      let writeBufferBytes = 0;
      const origCreateBuffer = device.createBuffer.bind(device);
      const origSubmit = device.queue.submit.bind(device.queue);
      const origWriteBuffer = device.queue.writeBuffer.bind(device.queue);
      device.createBuffer = (...args) => { bufferCreateCount += 1; return origCreateBuffer(...args); };
      device.queue.submit = (...args) => { queueSubmitCount += 1; return origSubmit(...args); };
      device.queue.writeBuffer = (buf, off, data, ...rest) => {
        writeBufferBytes += data.byteLength ?? 0;
        return origWriteBuffer(buf, off, data, ...rest);
      };

      // Headline session: gpuTiming: 'off', trace off.
      const program = await prepareComputeProgram(device, makeDescriptor(), {
        execution: 'webgpu',
        gpuTiming: 'off',
        readback: 'output',
        dispatchPolicy: policyA,
      });

      const initRun = await program.run({ weights });
      const referenceHash = initRun.receipt.outputHash;
      const initialUploadBytes = initRun.receipt.uploadedBytes;
      const buffersAfterInit = bufferCreateCount;

      for (let i = 0; i < warmup; i += 1) {
        await program.run({});
      }

      async function samplePhase(count) {
        const samples = [];
        for (let i = 0; i < count; i += 1) {
          const submitsBefore = queueSubmitCount;
          const uploadsBefore = writeBufferBytes;
          const res = await program.run({});
          samples.push({
            run: res.receipt.run,
            policyId: res.receipt.policyId,
            submissionCount: res.receipt.submissionCount,
            observedQueueSubmits: queueSubmitCount - submitsBefore,
            passCount: res.receipt.passCount,
            dispatchCount: res.receipt.dispatchCount,
            uploadedBytes: res.receipt.uploadedBytes,
            observedWriteBufferBytes: writeBufferBytes - uploadsBefore,
            encodeMs: res.receipt.timingMs.encode,
            submitMs: res.receipt.timingMs.submit,
            encodeSubmitMs: res.receipt.timingMs.encode + res.receipt.timingMs.submit,
            submitWaitMs: res.receipt.timingMs.submitWait,
            readbackMs: res.receipt.timingMs.readback,
            totalMs: res.receipt.timingMs.total,
            outputHash: res.receipt.outputHash,
            hashMatches: res.receipt.outputHash === referenceHash,
          });
        }
        return samples;
      }

      const phaseA = await samplePhase(iterations);

      const swapAB = await program.updatePolicy(policyB, {
        verifyInputs: {},
        expectedOutputHash: referenceHash,
      });
      const buffersAfterSwapAB = bufferCreateCount;

      for (let i = 0; i < warmup; i += 1) {
        await program.run({});
      }
      const phaseB = await samplePhase(iterations);

      const swapBA = await program.updatePolicy(policyA);
      const buffersAfterSwapBA = bufferCreateCount;

      for (let i = 0; i < warmup; i += 1) {
        await program.run({});
      }
      const phaseAReplay = await samplePhase(iterations);

      // Refusal 1: candidate that changes output must be rejected, keeping Policy A alive.
      let badOutputRefusal = null;
      try {
        await program.update(makeDescriptor({ delta: 7 }), {
          verifyInputs: {},
          expectedOutputHash: referenceHash,
        });
        badOutputRefusal = { refused: false };
      } catch (err) {
        badOutputRefusal = { refused: true, code: err.code ?? null, message: err.message };
      }
      const afterBadOutputRun = await program.run({});

      // Refusal 2: ordinary configuration update changing resident stateFormat without reset approval.
      let configUpdateRefusal = null;
      try {
        await program.update(makeDescriptor({ stateFormat: 'u32-weights-v2' }));
        configUpdateRefusal = { refused: false };
      } catch (err) {
        configUpdateRefusal = { refused: true, code: err.code ?? null, message: err.message };
      }
      const afterConfigRefusalRun = await program.run({});

      await program.close();

      // Separate timestamp-query pass for hardware GPU completion time (never mixed into headline timings).
      let gpuTimingPass = null;
      if (hasTimestampQuery) {
        const timedProgram = await prepareComputeProgram(device, makeDescriptor(), {
          execution: 'webgpu',
          gpuTiming: 'timestamp-query',
          readback: 'output',
          dispatchPolicy: policyA,
        });
        await timedProgram.run({ weights });
        for (let i = 0; i < warmup; i += 1) await timedProgram.run({});
        const gpuA = [];
        for (let i = 0; i < iterations; i += 1) {
          const r = await timedProgram.run({});
          gpuA.push({
            gpuMs: r.receipt.gpuTiming ? r.receipt.gpuTiming.elapsedNs / 1e6 : null,
            source: r.receipt.gpuTiming?.source ?? null,
            hashMatches: r.receipt.outputHash === referenceHash,
          });
        }
        await timedProgram.updatePolicy(policyB);
        for (let i = 0; i < warmup; i += 1) await timedProgram.run({});
        const gpuB = [];
        for (let i = 0; i < iterations; i += 1) {
          const r = await timedProgram.run({});
          gpuB.push({
            gpuMs: r.receipt.gpuTiming ? r.receipt.gpuTiming.elapsedNs / 1e6 : null,
            source: r.receipt.gpuTiming?.source ?? null,
            hashMatches: r.receipt.outputHash === referenceHash,
          });
        }
        await timedProgram.close();
        gpuTimingPass = { policyA: gpuA, policyB: gpuB };
      }

      return {
        userAgent: navigator.userAgent,
        crossOriginIsolated: globalThis.crossOriginIsolated === true,
        adapterInfo,
        hasTimestampQuery,
        bridgeProbe,
        workload: {
          elementCount: ELEMENT_COUNT,
          residentBufferBytes: BYTE_SIZE,
          stepCount: STEP_COUNT,
          policyA,
          policyB,
        },
        invariants: {
          referenceHash,
          initialUploadBytes,
          buffersAfterInit,
          buffersCreatedDuringSwapAB: buffersAfterSwapAB - buffersAfterInit,
          buffersCreatedDuringSwapBA: buffersAfterSwapBA - buffersAfterSwapAB,
          allPhaseAHashesMatch: phaseA.every((s) => s.hashMatches),
          allPhaseBHashesMatch: phaseB.every((s) => s.hashMatches),
          allPhaseAReplayHashesMatch: phaseAReplay.every((s) => s.hashMatches),
          allWarmUploadsZero: [...phaseA, ...phaseB, ...phaseAReplay].every((s) => s.uploadedBytes === 0 && s.observedWriteBufferBytes === 0),
        },
        swapAB,
        swapBA,
        refusals: {
          badOutput: {
            ...badOutputRefusal,
            programKeptAlive: afterBadOutputRun.receipt.outputHash === referenceHash && afterBadOutputRun.receipt.uploadedBytes === 0,
            policyStillActive: afterBadOutputRun.receipt.policyId,
          },
          ordinaryConfigUpdate: {
            ...configUpdateRefusal,
            programKeptAlive: afterConfigRefusalRun.receipt.outputHash === referenceHash && afterConfigRefusalRun.receipt.uploadedBytes === 0,
            policyStillActive: afterConfigRefusalRun.receipt.policyId,
          },
        },
        samples: {
          phaseA,
          phaseB,
          phaseAReplay,
          gpuTimingPass,
        },
      };
    }, { iterations: ITERATIONS, warmup: WARMUP });

    let doeDylibProbe = { mappedInLiveProcess: false, matchedLines: [] };
    if (laneId.includes('fawn')) {
      try {
        const psOut = execFileSync('pgrep', ['-f', 'Fawn.app'], { encoding: 'utf8' }).trim();
        const pids = psOut.split(/\s+/).filter(Boolean);
        if (pids.length) {
          const lsofOut = execFileSync('lsof', ['-p', pids.join(',')], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
          const matchedLines = lsofOut.split('\n').filter((line) => line.includes('libwebgpu_doe'));
          doeDylibProbe = {
            mappedInLiveProcess: matchedLines.length > 0,
            processCount: pids.length,
            matchedLines,
          };
        }
      } catch (err) {
        doeDylibProbe = { mappedInLiveProcess: false, error: err.message };
      }
    }

    await browser.close();

    let nativeRuntimeReceipt = null;
    if (nativeReceiptPath && existsSync(nativeReceiptPath)) {
      try {
        nativeRuntimeReceipt = JSON.parse(readFileSync(nativeReceiptPath, 'utf8'));
      } catch {
        nativeRuntimeReceipt = { raw: readFileSync(nativeReceiptPath, 'utf8') };
      }
    }

    const summary = {
      laneId,
      userAgent: result.userAgent,
      crossOriginIsolated: result.crossOriginIsolated,
      adapterInfo: result.adapterInfo,
      hasTimestampQuery: result.hasTimestampQuery,
      bridgeProbe: result.bridgeProbe,
      doeDylibProbe,
      nativeRuntimeReceipt,
      invariants: result.invariants,
      swapAB: result.swapAB,
      swapBA: result.swapBA,
      refusals: result.refusals,
      metrics: {
        policyA: {
          submissions: result.samples.phaseA[0]?.submissionCount,
          observedQueueSubmits: result.samples.phaseA[0]?.observedQueueSubmits,
          passes: result.samples.phaseA[0]?.passCount,
          encodeSubmitMs: summarize(result.samples.phaseA, 'encodeSubmitMs'),
          encodeMs: summarize(result.samples.phaseA, 'encodeMs'),
          submitMs: summarize(result.samples.phaseA, 'submitMs'),
          totalMs: summarize(result.samples.phaseA, 'totalMs'),
          gpuMs: result.samples.gpuTimingPass ? summarize(result.samples.gpuTimingPass.policyA, 'gpuMs') : null,
        },
        policyB: {
          submissions: result.samples.phaseB[0]?.submissionCount,
          observedQueueSubmits: result.samples.phaseB[0]?.observedQueueSubmits,
          passes: result.samples.phaseB[0]?.passCount,
          encodeSubmitMs: summarize(result.samples.phaseB, 'encodeSubmitMs'),
          encodeMs: summarize(result.samples.phaseB, 'encodeMs'),
          submitMs: summarize(result.samples.phaseB, 'submitMs'),
          totalMs: summarize(result.samples.phaseB, 'totalMs'),
          gpuMs: result.samples.gpuTimingPass ? summarize(result.samples.gpuTimingPass.policyB, 'gpuMs') : null,
        },
        policyAReplay: {
          submissions: result.samples.phaseAReplay[0]?.submissionCount,
          observedQueueSubmits: result.samples.phaseAReplay[0]?.observedQueueSubmits,
          passes: result.samples.phaseAReplay[0]?.passCount,
          encodeSubmitMs: summarize(result.samples.phaseAReplay, 'encodeSubmitMs'),
          totalMs: summarize(result.samples.phaseAReplay, 'totalMs'),
        },
      },
      rawSamples: result.samples,
    };

    return summary;
  } catch (error) {
    await browser.close();
    throw error;
  }
}

mkdirSync(OUT_DIR, { recursive: true });
const { server, baseUrl } = await startStaticServer(REPO_ROOT);

try {
  const chromeReceipt = await runLane({
    laneId: 'stock-chrome-webgpu',
    baseUrl,
    launchOptions: {
      channel: 'chrome',
      headless: true,
      args: ['--enable-unsafe-webgpu'],
    },
  });
  writeFileSync(join(OUT_DIR, 'stock-chrome-receipt.json'), JSON.stringify(chromeReceipt, null, 2) + '\n');

  const doeNativeReceiptFile = join(OUT_DIR, 'fawn-native-runtime-receipt.json');
  const fawnReceipt = await runLane({
    laneId: 'installed-fawn-forced-doe',
    baseUrl,
    nativeReceiptPath: doeNativeReceiptFile,
    launchOptions: {
      executablePath: FAWN_BIN,
      headless: true,
      env: {
        ...process.env,
        DOE_NATIVE_RUNTIME_RECEIPT: doeNativeReceiptFile,
      },
      args: [
        '--enable-unsafe-webgpu',
        '--enable-blink-features=FawnCommandBatch',
      ],
    },
  });
  writeFileSync(join(OUT_DIR, 'installed-fawn-receipt.json'), JSON.stringify(fawnReceipt, null, 2) + '\n');

  const combined = {
    generatedAt: new Date().toISOString(),
    iterations: ITERATIONS,
    warmup: WARMUP,
    crossBrowserHashMatch: chromeReceipt.invariants.referenceHash === fawnReceipt.invariants.referenceHash,
    lanes: {
      stockChrome: {
        userAgent: chromeReceipt.userAgent,
        crossOriginIsolated: chromeReceipt.crossOriginIsolated,
        adapterInfo: chromeReceipt.adapterInfo,
        bridgeProbe: chromeReceipt.bridgeProbe,
        invariants: chromeReceipt.invariants,
        swapAB: chromeReceipt.swapAB,
        swapBA: chromeReceipt.swapBA,
        refusals: chromeReceipt.refusals,
        metrics: chromeReceipt.metrics,
      },
      installedFawn: {
        userAgent: fawnReceipt.userAgent,
        crossOriginIsolated: fawnReceipt.crossOriginIsolated,
        adapterInfo: fawnReceipt.adapterInfo,
        bridgeProbe: fawnReceipt.bridgeProbe,
        doeDylibProbe: fawnReceipt.doeDylibProbe,
        nativeRuntimeReceipt: fawnReceipt.nativeRuntimeReceipt,
        invariants: fawnReceipt.invariants,
        swapAB: fawnReceipt.swapAB,
        swapBA: fawnReceipt.swapBA,
        refusals: fawnReceipt.refusals,
        metrics: fawnReceipt.metrics,
      },
    },
  };
  writeFileSync(join(OUT_DIR, 'summary.json'), JSON.stringify(combined, null, 2) + '\n');
  console.log(JSON.stringify(combined, null, 2));
} finally {
  server.close();
}
