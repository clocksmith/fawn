// Two-origin shared-weights fixture, stock-browser and Fawn arms. Usage:
//   PLAYWRIGHT=/path/to/playwright/index.mjs node run-two-origin.mjs [out.json]
// Each arm launches its own browser, loads the fixture in two tabs, and records GPU
// process memory: after A loads, the peak while B loads, after B loads, and after A's
// device is destroyed (plus optional adversarial 1-byte rejection and CoW isolation arms).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === 'win32';
const SCRATCH = process.env.SCRATCH || path.join(os.tmpdir(), 'shared-weights-browser');
const MIB = Number(process.env.WEIGHT_MIB || 96);
const STEPS = 8;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let chromium = null;
let winSampler = null;

async function loadChromium() {
  if (chromium) return chromium;
  const playwrightSpec = process.env.PLAYWRIGHT || 'playwright';
  const mod = await import(fs.existsSync(playwrightSpec) ? pathToFileURL(path.resolve(playwrightSpec)).href : playwrightSpec);
  chromium = mod.chromium;
  return chromium;
}

export function resolveChromeBinary(env = process.env, platform = process.platform) {
  return env.CHROME || (platform === 'win32' ? '' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
}

export function hasConfiguredArms(env = process.env, platform = process.platform) {
  const repeats = Number(env.REPEATS || 3);
  const endings = (env.ENDINGS || 'destroy-device-mid-run,destroy-device,close-tab').split(',').filter(Boolean);
  const chrome = resolveChromeBinary(env, platform);
  const willRunStock = env.SKIP_STOCK !== '1' && Boolean(chrome) && repeats > 0 && endings.length > 0;
  const hasFawn = Boolean(env.FAWN_BINARY && env.FAWN_DOE_LIB);
  const willRunFawnLoop = hasFawn && repeats > 0 && endings.length > 0;
  const willRunAdversarial = hasFawn && env.FAWN_TEST_SHARED_WEIGHTS === '1' && env.FAWN_TEST_ADVERSARIAL === '1' && env.SKIP_UPLOAD_SHARING !== '1';
  return willRunStock || willRunFawnLoop || willRunAdversarial;
}

function serve() {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      const name = path.basename(new URL(request.url, 'http://x').pathname) || 'index.html';
      const file = path.join(here, name);
      if (!['index.html', 'fixture-core.js', 'shared-worker.js'].includes(name)) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'Content-Type': types[path.extname(name)], 'Cache-Control': 'no-store' });
      response.end(fs.readFileSync(file));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// Persistent Windows sampler avoids spawning a PowerShell process on every 25 ms memory sample.
// Reports PrivateMemorySize64, WorkingSet64, and OS system-wide CommitTotal (GetPerformanceInfo).
function createWin32Sampler() {
  const psScript = [
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class FawnWinMem {',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct PERF_INFO {',
    '    public uint cb; public UIntPtr CommitTotal; public UIntPtr CommitLimit; public UIntPtr CommitPeak;',
    '    public UIntPtr PhysicalTotal; public UIntPtr PhysicalAvailable; public UIntPtr SystemCache;',
    '    public UIntPtr KernelTotal; public UIntPtr KernelPaged; public UIntPtr KernelNonpaged;',
    '    public UIntPtr PageSize; public uint HandleCount; public uint ProcessCount; public uint ThreadCount;',
    '  }',
    '  [DllImport("psapi.dll", SetLastError = true)]',
    '  public static extern bool GetPerformanceInfo(out PERF_INFO info, uint size);',
    '  public static double SysCommitMiB() {',
    '    PERF_INFO pi; pi.cb = (uint)Marshal.SizeOf(typeof(PERF_INFO));',
    '    if (!GetPerformanceInfo(out pi, pi.cb)) return -1;',
    '    return ((double)pi.CommitTotal.ToUInt64() * (double)pi.PageSize.ToUInt64()) / 1048576.0;',
    '  }',
    '}',
    '"@',
    'while (($line = [Console]::In.ReadLine()) -ne $null) {',
    '  $parts = $line.Split(" ")',
    '  if ($parts[0] -eq "QUIT") { break }',
    '  if ($parts[0] -eq "GPU") {',
    '    $ppid = [int]$parts[1]',
    '    $p = Get-CimInstance Win32_Process -Filter "ParentProcessId=$ppid" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like "*--type=gpu-process*" } | Select-Object -First 1',
    '    if ($p) { [Console]::Out.WriteLine($p.ProcessId) } else { [Console]::Out.WriteLine("0") }',
    '  } elseif ($parts[0] -eq "MEM") {',
    '    $pidNum = [int]$parts[1]',
    '    try {',
    '      $pr = [System.Diagnostics.Process]::GetProcessById($pidNum)',
    '      $pr.Refresh()',
    '      $priv = [math]::Round($pr.PrivateMemorySize64 / 1048576.0, 2)',
    '      $ws = [math]::Round($pr.WorkingSet64 / 1048576.0, 2)',
    '      $sys = [math]::Round([FawnWinMem]::SysCommitMiB(), 2)',
    '      [Console]::Out.WriteLine("OK $priv $ws $sys")',
    '    } catch { [Console]::Out.WriteLine("DEAD") }',
    '  }',
    '  [Console]::Out.Flush()',
    '}',
  ].join('\n');
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', encoded], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let buffer = '';
  let closedError = null;
  const waiters = [];
  const failWaiters = (err) => {
    closedError = closedError || err;
    while (waiters.length) waiters.shift().reject(closedError);
  };
  child.once('error', (err) => failWaiters(err));
  child.once('exit', (code, signal) => failWaiters(new Error(`win32 sampler exited (${code ?? signal})`)));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (waiters.length) waiters.shift().resolve(line);
    }
  });
  let queue = Promise.resolve();
  const ask = (cmd) => {
    const next = queue.then(() => new Promise((resolve, reject) => {
      if (closedError || child.exitCode !== null || child.signalCode !== null) {
        reject(closedError || new Error('win32 sampler exited'));
        return;
      }
      waiters.push({ resolve, reject });
      child.stdin.write(`${cmd}\n`, (err) => {
        if (err) failWaiters(err);
      });
    }));
    queue = next.catch(() => {});
    return next;
  };
  return {
    async gpuProcess(browserPid) {
      const out = await ask(`GPU ${browserPid}`);
      const pid = Number(out);
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    },
    async sample(pid) {
      const out = await ask(`MEM ${pid}`);
      if (!out.startsWith('OK ')) return null;
      const [, priv, ws, sys] = out.split(/\s+/);
      return { mib: Number(priv), workingSetMiB: Number(ws), sysCommitMiB: Number(sys) };
    },
    close() {
      failWaiters(new Error('win32 sampler closed'));
      try { child.stdin.write('QUIT\n'); child.stdin.end(); } catch {}
      try { child.kill('SIGTERM'); } catch {}
    },
  };
}

// VMMAP=1 (macOS): the GPU process's memory regions by type (dirty MiB of at least 8).
function regions(pid) {
  if (IS_WIN || process.env.VMMAP !== '1') return undefined;
  const out = {};
  for (const line of execFileSync('vmmap', ['-summary', String(pid)], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')) {
    const m = line.match(/^(\S.*?)\s{2,}([\d.]+[KMG])\s+([\d.]+[KMG])\s+([\d.]+[KMG])\s+([\d.]+[KMG])/);
    if (!m) continue;
    const mib = (t) => Number(t.slice(0, -1)) * { K: 1 / 1024, M: 1, G: 1024 }[t.slice(-1)];
    if (mib(m[4]) + mib(m[5]) >= 8) out[m[1].trim()] = { dirty: Math.round(mib(m[4])), swapped: Math.round(mib(m[5])) };
  }
  return out;
}

async function gpuProcess(browserPid) {
  if (IS_WIN) return winSampler.gpuProcess(browserPid);
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
  const row = rows.find((line) => line.trim().split(/\s+/)[1] === String(browserPid) && line.includes('--type=gpu-process'));
  return row ? Number(row.trim().split(/\s+/)[0]) : null;
}

async function sampleMemory(pid) {
  if (IS_WIN) {
    const s = await winSampler.sample(pid);
    if (!s) throw new Error(`Windows GPU process ${pid} exited during memory sample`);
    return s;
  }
  const text = execFileSync('footprint', [String(pid)], { encoding: 'utf8' });
  const match = text.match(/Footprint:\s+([\d.]+)\s+(KB|MB|GB)/);
  if (!match) throw new Error('footprint output not understood');
  return { mib: Number(match[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[match[2]] };
}

async function settled(pid) { // Async GPU frees settle; wait for three readings within 2 MiB.
  const readings = [await sampleMemory(pid)];
  const maxTries = IS_WIN ? 20 : 40;
  const intervalMs = IS_WIN ? 400 : 700;
  for (let tries = 0; tries < maxTries; tries++) {
    await sleep(intervalMs);
    readings.push(await sampleMemory(pid));
    const last = readings.slice(-3);
    if (last.length === 3 && Math.max(...last.map((r) => r.mib)) - Math.min(...last.map((r) => r.mib)) < 2) return last[2];
  }
  return readings.at(-1);
}

export function parseSharedUploadStderr(text) {
  const out = {
    listedCount: null,
    listNotReadable: [],
    firstCount: 0,
    firstBytes: 0,
    joinedCount: 0,
    joinedBytes: 0,
    privateCopyCount: 0,
    privateCopyBytes: 0,
    writeRefusedCount: 0,
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    let m;
    if ((m = line.match(/doe_shared_upload:\s+(\d+)\s+hashes listed/))) out.listedCount = Number(m[1]);
    else if ((m = line.match(/doe_shared_upload:\s+list not readable:\s+(.+)/))) out.listNotReadable.push(m[1]);
    else if ((m = line.match(/doe_shared_upload:\s+first\s+size=(\d+)/))) { out.firstCount++; out.firstBytes += Number(m[1]); }
    else if ((m = line.match(/doe_shared_upload:\s+joined\s+size=(\d+)/))) { out.joinedCount++; out.joinedBytes += Number(m[1]); }
    else if ((m = line.match(/doe_shared_buffer_private_copy:\s+path=\S+\s+size=(\d+)/))) { out.privateCopyCount++; out.privateCopyBytes += Number(m[1]); }
    else if (/doe_shared_buffer_write_refused:/.test(line)) out.writeRefusedCount++;
  }
  return out;
}

const baseEnv = { ...process.env };
delete baseEnv.DOE_SHARED_UPLOAD_LIST;
delete baseEnv.DOE_SHARED_UPLOAD_TRACE;

// Windows classic headless keeps full GPU + Network sandbox cleanly with direct spawn + stderr capture.
const WIN_BASE_ARGS = [
  '--disable-field-trial-config',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-back-forward-cache',
  '--disable-breakpad',
  '--disable-client-side-phishing-detection',
  '--disable-component-extensions-with-background-pages',
  '--disable-component-update',
  '--no-default-browser-check',
  '--disable-default-apps',
  '--disable-dev-shm-usage',
  '--disable-extensions',
  '--disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,BoundaryEventDispatchTracksNodeRemoval,DestroyProfileOnBrowserClose,DialMediaRouteProvider,GlobalMediaControls,HttpsUpgrades,LensOverlay,MediaRouter,PaintHolding,ThirdPartyStoragePartitioning,Translate,AutoDeElevate,RenderDocument,OptimizationHints',
  '--enable-features=CDPScreenshotNewSurface',
  '--disable-hang-monitor',
  '--disable-ipc-flooding-protection',
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--disable-renderer-backgrounding',
  '--force-color-profile=srgb',
  '--metrics-recording-only',
  '--no-first-run',
  '--password-store=basic',
  '--use-mock-keychain',
  '--no-service-autorun',
  '--disable-search-engine-choice-screen',
  '--unsafely-disable-devtools-self-xss-warnings',
  '--edge-skip-compat-layer-relaunch',
  '--enable-automation',
  '--disable-infobars',
  '--disable-sync',
  '--hide-scrollbars',
  '--mute-audio',
  '--no-startup-window',
  '--noerrdialogs',
];

async function launch(name, spec = {}) {
  const profile = path.join(SCRATCH, `profile-${name}-${Date.now()}`);
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const defaultHeadless = IS_WIN ? '--headless' : '--headless=new';
  const launchArgs = IS_WIN
    ? [...(spec.args || [defaultHeadless]), ...WIN_BASE_ARGS, '--remote-debugging-port=0', `--user-data-dir=${profile}`]
    : [...(spec.args || [defaultHeadless]), '--remote-debugging-port=0', `--user-data-dir=${profile}`,
        '--no-first-run', '--no-default-browser-check', '--disable-background-networking', 'about:blank'];
  const child = spawn(spec.binary || resolveChromeBinary(), launchArgs, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...baseEnv, ...(spec.env || {}) },
  });
  const exited = new Promise((resolve) => child.once('close', resolve));
  const rmProfile = () => {
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  };
  const stderr = [];
  let browser;
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let buffered = '', doneFlag = false;
      const done = (fn, value) => {
        if (doneFlag) return;
        doneFlag = true;
        clearTimeout(timer);
        child.off('exit', onExit);
        fn(value);
      };
      const timer = setTimeout(() => done(reject, new Error('browser did not report a debugging endpoint')), 30000);
      const onExit = (code, signal) => done(reject, new Error(`browser exited before endpoint (${code ?? signal})`));
      child.once('exit', onExit);
      child.stderr.on('data', (chunk) => {
        buffered += chunk;
        stderr.push(String(chunk));
        const match = buffered.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) done(resolve, match[1]);
      });
    });
    const pwChromium = await loadChromium();
    browser = await pwChromium.connectOverCDP(endpoint);
  } catch (error) {
    await browser?.close().catch(() => {});
    child.kill('SIGTERM');
    await Promise.race([exited, sleep(1500)]);
    rmProfile();
    throw error;
  }
  const version = browser.version();
  const close = async () => {
    await browser.close().catch(() => {});
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await Promise.race([exited, sleep(1500)]);
    rmProfile();
  };
  return { browser, context: browser.contexts()[0], pid: child.pid, version, close, stderr: () => stderr.join('') };
}

// ending: 'destroy-device' calls device.destroy() from A; 'close-tab' closes A's tab the ordinary way;
// 'destroy-device-mid-run' destroys A's device while B is part-way through a long checked run;
// 'adversarial-1byte' checks that a 1-byte-flipped upload on B does not join A's shared handle;
// 'cow-isolation' mutates A's shared weight buffer via queue.writeBuffer and checks B stays isolated.
async function arm(name, urlA, urlB, note, ending, spec = {}) {
  const run = await launch(name, spec);
  const result = { name, note, ending, browser: run.version, urlA, urlB };
  try {
    const pageA = await run.context.newPage();
    await pageA.goto(urlA);
    await pageA.waitForFunction(() => window.fixture);
    let gpu = null;
    for (let tries = 0; tries < 20 && !gpu; tries++) {
      gpu = await gpuProcess(run.pid);
      if (!gpu) await sleep(150);
    }
    if (!gpu) throw new Error('GPU process not found');
    const baseMem = await settled(gpu);
    result.baseMiB = baseMem.mib;
    if (IS_WIN) { result.workingSetBaseMiB = baseMem.workingSetMiB; result.sysCommitBaseMiB = baseMem.sysCommitMiB; }
    result.loadA = await pageA.evaluate(() => window.fixture.load());
    if (!result.loadA?.ok) throw new Error(`loadA failed: ${JSON.stringify(result.loadA)}`);
    const afterA = await settled(gpu);
    result.afterAMiB = afterA.mib;
    if (IS_WIN) { result.workingSetAfterAMiB = afterA.workingSetMiB; result.sysCommitAfterAMiB = afterA.sysCommitMiB; }
    result.regionsAfterA = regions(gpu);

    // Sample across opening B's tab: a new renderer can move GPU-process memory before any upload.
    let openPeak = 0, openSampling = true;
    const openSampler = (async () => {
      while (openSampling) {
        const s = await sampleMemory(gpu).catch(() => null);
        if (s) openPeak = Math.max(openPeak, s.mib);
        await sleep(25);
      }
    })();
    let pageB;
    try {
      pageB = await run.context.newPage();
      await pageB.goto(urlB);
      await pageB.waitForFunction(() => window.fixture);
      await sleep(1500);
      result.peakWhileOpeningBMiB = openPeak;
      // Control: B's tab is open and idle, before it asks for a device or uploads anything.
      const afterBOpen = await settled(gpu);
      result.afterBOpenedNotLoadedMiB = afterBOpen.mib;
      if (IS_WIN) result.sysCommitAfterBOpenedMiB = afterBOpen.sysCommitMiB;
      const samples = []; let sampling = true;
      const sampler = (async () => {
        while (sampling) {
          const s = await sampleMemory(gpu).catch(() => null);
          if (s) samples.push({ atMs: Date.now(), mib: s.mib });
          await sleep(25);
        }
      })();
      let loadEndMs;
      try {
        result.loadB = await pageB.evaluate(() => window.fixture.load());
        if (!result.loadB?.ok) throw new Error(`loadB failed: ${JSON.stringify(result.loadB)}`);
        loadEndMs = Date.now();
        await sleep(1500); // Keep sampling briefly: the spike can land after load() resolves.
      } finally {
        sampling = false;
        await sampler.catch(() => {});
      }
      const peak = samples.reduce((best, sample) => (sample.mib > best.mib ? sample : best), samples[0] ?? { atMs: Date.now(), mib: afterBOpen.mib });
      const marks = result.loadB?.marks ?? {};
      const phases = [['deviceOpen', 'opening the device'], ['bufferCreated', 'creating the buffer'], ['hostFilled', 'filling the host copy'],
        ['writeReturned', 'the queue write call'], ['uploadDone', 'waiting for the upload to finish'], ['sessionOpen', 'opening the session']];
      let phase = peak.atMs > loadEndMs ? 'after load() returned' : 'after the last mark';
      if (marks.start !== undefined && peak.atMs < marks.start) phase = 'before load() started (no rise during load)';
      else for (const [key, label] of phases) if (marks[key] !== undefined && peak.atMs <= marks[key]) { phase = `during ${label}`; break; }
      result.peakDuringBLoadMiB = peak.mib;
      result.peak = { mib: peak.mib, msAfterLoadStart: Math.round(peak.atMs - (marks.start ?? samples[0]?.atMs ?? peak.atMs)), phase, sampleCount: samples.length };
      result.loadBMs = marks.sessionOpen !== undefined ? Math.round(marks.sessionOpen - marks.start) : null;
      const afterB = await settled(gpu);
      result.afterBMiB = afterB.mib;
      if (IS_WIN) {
        result.workingSetAfterBMiB = afterB.workingSetMiB;
        result.sysCommitAfterBMiB = afterB.sysCommitMiB;
        result.sysCommitAddedByBMiB = Math.round((afterB.sysCommitMiB - afterBOpen.sysCommitMiB) * 100) / 100;
      }
      result.regionsAfterB = regions(gpu);
    } finally {
      openSampling = false;
      await openSampler.catch(() => {});
    }

    if (spec.fawn) {
      // Optional browser-side CDP inspection (present on macOS builds carrying the CDP patch).
      const cdp = await run.browser.newBrowserCDPSession();
      const ask = (share) => cdp.send('Browser.fawnShareIdenticalBuffers', { minBytes: MIB << 20, share })
        .catch((error) => {
          const message = String(error?.message || error);
          const unsupported = /wasn't found|not found/i.test(message);
          return { ok: false, unsupported, message };
        });
      result.nativeBeforeSharing = await ask(false);
      if (spec.share && !result.nativeBeforeSharing.unsupported) {
        for (let tries = 0; tries < 5; tries++) {
          result.sharing = await ask(true);
          if (result.sharing.adopted > 0) break;
          await sleep(500);
        }
        result.afterSharingMiB = (await settled(gpu)).mib;
        result.returnedBySharingMiB = result.afterBMiB - result.afterSharingMiB;
      }
      result.nativeAfter = result.nativeBeforeSharing.unsupported ? result.nativeBeforeSharing : await ask(false);
      result.runtimeAbiMismatchLogged = /runtime_abi_(mismatch|unverifiable)/.test(run.stderr());
      spec.count = result.nativeBeforeSharing.unsupported ? null : ask;
    }

    result.stepsA = await pageA.evaluate((n) => window.fixture.step(n), STEPS);
    result.stepsB = await pageB.evaluate((n) => window.fixture.step(n), STEPS);

    if (ending === 'adversarial-1byte') {
      const idx = spec.flipWord ?? 1024;
      result.probeA = await pageA.evaluate((w) => window.fixture.readWeightWord(w), idx);
      result.probeB = await pageB.evaluate((w) => window.fixture.readWeightWord(w), idx);
      result.destroyA = await pageA.evaluate(() => window.fixture.destroyDevice());
      result.stepsBAfterADestroyed = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
      result.afterADestroyedMiB = (await settled(gpu)).mib;
    } else if (ending === 'cow-isolation') {
      const idx = spec.mutateWord ?? 1024;
      const mutatedValue = 0xdeadbeef;
      result.probeABefore = await pageA.evaluate((w) => window.fixture.readWeightWord(w), idx);
      result.probeBBefore = await pageB.evaluate((w) => window.fixture.readWeightWord(w), idx);
      result.mutateA = await pageA.evaluate(([w, v]) => window.fixture.mutateWeight(w, v), [idx, mutatedValue]);
      // Pre-existing GPUBindGroup on A must follow the private CoW copy; B stays original.
      result.probeAAfter = await pageA.evaluate((w) => window.fixture.readWeightWord(w), idx);
      result.probeBAfter = await pageB.evaluate((w) => window.fixture.readWeightWord(w), idx);
      result.stepsAAfterMutate = await pageA.evaluate((n) => window.fixture.step(n), STEPS);
      result.stepsBAfterMutate = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
      result.destroyA = await pageA.evaluate(() => window.fixture.destroyDevice());
      result.stepsBAfterADestroyed = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
      result.afterADestroyedMiB = (await settled(gpu)).mib;
    } else if (ending === 'close-tab') {
      await pageA.close();
      await sleep(1000);
      result.stepsBAfterAClosed = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
      result.afterAClosedMiB = (await settled(gpu)).mib;
    } else if (ending === 'destroy-device-mid-run') {
      // Device isolation: B starts a long run, every step compared with the CPU reference; A's device is destroyed part-way.
      const startedMs = Date.now();
      const running = pageB.evaluate((n) => window.fixture.step(n), MID_RUN_STEPS).then((steps) => ({ steps, endedMs: Date.now() }));
      await sleep(MID_RUN_DELAY_MS);
      result.destroyA = await pageA.evaluate(() => window.fixture.destroyDevice());
      const destroyedMs = Date.now();
      const done = await running;
      result.stepsBAfterADestroyed = done.steps;
      result.midRun = { steps: MID_RUN_STEPS, runMs: done.endedMs - startedMs, destroyedAtMs: destroyedMs - startedMs,
        destroyedWhileBRunning: destroyedMs < done.endedMs };
      result.stepsAAfterDestroy = await pageA.evaluate((n) => window.fixture.step(n), 1).catch((e) => ({ ok: false, reason: String(e).slice(0, 120) }));
      result.afterADestroyedMiB = (await settled(gpu)).mib;
    } else {
      result.destroyA = await pageA.evaluate(() => window.fixture.destroyDevice());
      result.stepsBAfterADestroyed = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
      result.afterADestroyedMiB = (await settled(gpu)).mib;
    }

    if (spec.count) result.nativeAfterAGone = await spec.count(false);
    if (spec.fawn) result.sharedUploads = parseSharedUploadStderr(run.stderr());
    result.addedByBMiB = Math.round((result.afterBMiB - result.afterBOpenedNotLoadedMiB) * 100) / 100;
    result.addedByOpeningBMiB = Math.round((result.afterBOpenedNotLoadedMiB - result.afterAMiB) * 100) / 100;
    result.peakAboveSettledMiB = Math.round((result.peakDuringBLoadMiB - result.afterBMiB) * 100) / 100;
    result.gpuProcessAlive = (await gpuProcess(run.pid)) === gpu;
  } catch (error) {
    result.error = String(error?.message || error);
    if (spec.fawn) result.sharedUploads = parseSharedUploadStderr(run.stderr());
  } finally {
    await run.close();
  }
  return result;
}

export function evaluateArmVerdict(a, mib = MIB) {
  if (!a || a.error) return null;
  const requireDestroyed = a.ending !== 'close-tab' ? { aDestroyed: a.destroyA?.ok === true } : {};
  if (a.name === 'fawn-doe-upload-sharing') {
    const bAfter = a.stepsBAfterADestroyed ?? a.stepsBAfterAClosed;
    const cdpAvailable = a.nativeBeforeSharing && !a.nativeBeforeSharing.unsupported;
    a.verdict = {
      ...(cdpAvailable
        ? {
            oneAllocationOnceBothLoaded: a.nativeBeforeSharing?.allocations === 1,
            secondLoadPeakUnderOneAndAHalfCopies: a.peakDuringBLoadMiB - a.afterBOpenedNotLoadedMiB < mib * 1.5,
            ...(a.midRun ? {} : { oneAllocationAfterAGone: a.nativeAfterAGone?.allocations === 1 }),
          }
        : {
            listReadable: (a.sharedUploads?.listNotReadable?.length ?? 1) === 0,
            sharedUploadObserved: a.sharedUploads?.firstCount >= 1 && a.sharedUploads?.joinedCount >= 1 && a.sharedUploads?.joinedBytes >= (mib << 20),
          }),
      bothCorrect: a.stepsA?.ok === true && a.stepsB?.ok === true,
      ...requireDestroyed,
      bCorrectAfterAGone: bAfter?.ok === true,
      noAbiMismatchLogged: a.runtimeAbiMismatchLogged === false,
      gpuProcessAlive: a.gpuProcessAlive === true,
      ...(a.midRun ? { aDestroyedWhileBRunning: a.midRun.destroyedWhileBRunning, aStoppedWorking: a.stepsAAfterDestroy?.ok === false } : {}),
    };
    a.pass = Object.values(a.verdict).every(Boolean);
    return a.verdict;
  }
  if (a.name === 'fawn-doe-upload-adversarial-1byte') {
    a.verdict = {
      listReadable: (a.sharedUploads?.listNotReadable?.length ?? 1) === 0,
      firstOfferedOnce: a.sharedUploads?.firstCount === 1,
      flippedRejectedFromJoining: a.sharedUploads?.joinedCount === 0 && a.sharedUploads?.joinedBytes === 0,
      bothProbesDistinctAndExact: a.probeA?.ok === true && a.probeB?.ok === true && a.probeA.value !== a.probeB.value,
      bothCorrect: a.stepsA?.ok === true && a.stepsB?.ok === true,
      ...requireDestroyed,
      bCorrectAfterAGone: a.stepsBAfterADestroyed?.ok === true,
      noAbiMismatchLogged: a.runtimeAbiMismatchLogged === false,
      gpuProcessAlive: a.gpuProcessAlive === true,
    };
    a.pass = Object.values(a.verdict).every(Boolean);
    return a.verdict;
  }
  if (a.name === 'fawn-doe-upload-cow-isolation') {
    a.verdict = {
      listReadable: (a.sharedUploads?.listNotReadable?.length ?? 1) === 0,
      sharedBeforeWrite: a.sharedUploads?.firstCount === 1 && a.sharedUploads?.joinedCount === 1 && a.sharedUploads?.joinedBytes >= (mib << 20),
      bothCorrectBeforeMutate: a.stepsA?.ok === true && a.stepsB?.ok === true,
      bothProbesExactBeforeMutate: a.probeABefore?.ok === true && a.probeBBefore?.ok === true && a.probeABefore.value === a.probeBBefore.value,
      cowTriggered: a.sharedUploads?.privateCopyCount >= 1 && a.sharedUploads?.privateCopyBytes >= (mib << 20),
      mutateSucceeded: a.mutateA?.ok === true,
      preExistingBindGroupFollowedOnA: a.probeAAfter?.ok === true && a.probeAAfter.value === 0xdeadbeef,
      bUnchangedAndIsolated: a.probeBAfter?.ok === true && a.probeBAfter.value === a.probeBBefore?.value && a.probeBAfter.value !== 0xdeadbeef,
      bothCorrectAfterMutate: a.stepsAAfterMutate?.ok === true && a.stepsBAfterMutate?.ok === true,
      ...requireDestroyed,
      bCorrectAfterAGone: a.stepsBAfterADestroyed?.ok === true,
      noAbiMismatchLogged: a.runtimeAbiMismatchLogged === false,
      gpuProcessAlive: a.gpuProcessAlive === true,
    };
    a.pass = Object.values(a.verdict).every(Boolean);
    return a.verdict;
  }
  if (a.name === 'fawn-doe-sharing-on') {
    const bAfter = a.stepsBAfterADestroyed ?? a.stepsBAfterAClosed;
    a.verdict = {
      twoAllocationsBefore: a.nativeBeforeSharing?.allocations === 2,
      oneAllocationAfter: a.nativeAfter?.allocations === 1,
      bothCorrectAfterSharing: a.stepsA?.ok === true && a.stepsB?.ok === true,
      ...requireDestroyed,
      bCorrectAfterAGone: bAfter?.ok === true,
      ...(a.midRun ? { aDestroyedWhileBRunning: a.midRun.destroyedWhileBRunning } : { oneAllocationAfterAGone: a.nativeAfterAGone?.allocations === 1 }),
      noAbiMismatchLogged: a.runtimeAbiMismatchLogged === false,
    };
    a.pass = Object.values(a.verdict).every(Boolean);
    return a.verdict;
  }
  return null;
}

export function evaluateRun(arms, mib = MIB) {
  for (const a of arms) evaluateArmVerdict(a, mib);
  const failed = arms.length === 0 || arms.some((a) => Boolean(a.error) || a.pass === false);
  return { failed, exitCode: failed ? 1 : 0 };
}

let MID_RUN_STEPS = Number(process.env.MID_RUN_STEPS || 20000);
let MID_RUN_DELAY_MS = Number(process.env.MID_RUN_DELAY_MS || 400);

async function main() {
  if (!hasConfiguredArms(process.env, process.platform)) {
    console.error('No browser arms configured; set CHROME or FAWN_BINARY + FAWN_DOE_LIB');
    process.exitCode = 1;
    return;
  }
  await loadChromium();
  const CHROME = resolveChromeBinary(process.env, process.platform);
  const REPEATS = Number(process.env.REPEATS || 3);
  MID_RUN_STEPS = Number(process.env.MID_RUN_STEPS || 20000);
  MID_RUN_DELAY_MS = Number(process.env.MID_RUN_DELAY_MS || 400);
  const ENDINGS = (process.env.ENDINGS || 'destroy-device-mid-run,destroy-device,close-tab').split(',').filter(Boolean);
  // Fawn arms run when FAWN_BINARY names a Fawn Chromium build and FAWN_DOE_LIB its Doe library.
  // Sharing off and on use the same binary, library and switches; only the env list / CDP call differs.
  const FAWN_BINARY = process.env.FAWN_BINARY;
  const FAWN_DOE_LIB = process.env.FAWN_DOE_LIB;
  const fawnArgs = (runtime) => [
    ...(process.env.FAWN_HEADLESS === '0' ? [] : [IS_WIN ? '--headless' : '--headless=new']),
    `--use-webgpu-runtime=${runtime}`,
    ...(runtime === 'doe' ? [`--doe-webgpu-library-path=${FAWN_DOE_LIB}`] : []),
    '--enable-unsafe-webgpu',
    ...(IS_WIN ? ['--ignore-gpu-blocklist'] : []),
    '--enable-logging=stderr',
  ];
  // The fixture's weights, hashed, in a list beside the Doe library (readable by the sandboxed GPU process).
  let uploadList = null;
  const testSharing = process.env.FAWN_TEST_SHARED_WEIGHTS === '1';
  const testAdversarial = process.env.FAWN_TEST_ADVERSARIAL === '1';
  if (testSharing && FAWN_BINARY && FAWN_DOE_LIB && process.env.SKIP_UPLOAD_SHARING !== '1') {
    const { weightWord } = await import('./fixture-core.js');
    const words = new Uint32Array(MIB << 18);
    for (let i = 0; i < words.length; i++) words[i] = weightWord(i);
    const digest = createHash('sha256').update(new Uint8Array(words.buffer)).digest('hex');
    uploadList = path.join(path.dirname(FAWN_DOE_LIB), `fixture-${MIB}mib.sha256`);
    fs.writeFileSync(uploadList, `${digest}\n`);
  }

  const arms = [];
  let server = null;
  try {
    const started = await serve();
    server = started.server;
    const port = started.port;
    winSampler = IS_WIN ? createWin32Sampler() : null;
    const query = (seed, extra = '') => `index.html?mib=${MIB}&seed=${seed}${extra}`;
    const urls = {
      twoOrigins: [`http://127.0.0.1:${port}/${query(0x1234567)}`, `http://localhost:${port}/${query(0x89abcdef)}`],
      twoOriginsFlippedB: [`http://127.0.0.1:${port}/${query(0x1234567)}`, `http://localhost:${port}/${query(0x89abcdef, '&flipWord=1024')}`],
      sharedWorker: [`http://127.0.0.1:${port}/${query(0x1234567, '&mode=shared-worker')}`, `http://127.0.0.1:${port}/${query(0x89abcdef, '&mode=shared-worker')}`],
    };
    for (let repeat = 0; repeat < REPEATS; repeat++) {
      for (const ending of ENDINGS) {
        if (process.env.SKIP_STOCK !== '1' && CHROME) {
          // 127.0.0.1 and localhost are different origins and different sites served by one server.
          arms.push(await arm('stock-two-origins', ...urls.twoOrigins, 'stock Chrome, two origins, one device each', ending));
          arms.push(await arm('stock-shared-worker', ...urls.sharedWorker,
            'stock Chrome, one origin, both tabs use one shared worker holding one device and one copy', ending));
        }
        if (FAWN_BINARY && FAWN_DOE_LIB) {
          arms.push(await arm('fawn-doe-sharing-off', ...urls.twoOrigins, 'Fawn on Doe, two origins, one device each, nothing shared', ending,
            { binary: FAWN_BINARY, args: fawnArgs('doe'), fawn: true, share: false }));
          if (testSharing && process.env.SKIP_CDP_SHARING !== '1' && !IS_WIN) {
            arms.push(await arm('fawn-doe-sharing-on', ...urls.twoOrigins, 'Fawn on Doe, two origins, one device each, identical buffers shared by the browser', ending,
              { binary: FAWN_BINARY, args: fawnArgs('doe'), fawn: true, share: true }));
          }
          if (uploadList) {
            arms.push(await arm('fawn-doe-upload-sharing', ...urls.twoOrigins,
              'Fawn on Doe, two origins, one device each, listed weights shared as they are uploaded; no call from the browser side', ending,
              { binary: FAWN_BINARY, args: fawnArgs('doe'), fawn: true, share: false, env: { DOE_SHARED_UPLOAD_LIST: uploadList } }));
          }
          if (process.env.SKIP_DAWN !== '1') {
            arms.push(await arm('fawn-dawn-two-origins', ...urls.twoOrigins, 'the same Fawn binary on Dawn; the sharing call is expected to find nothing', ending,
              { binary: FAWN_BINARY, args: fawnArgs('dawn'), fawn: true, share: testSharing && !IS_WIN }));
          }
        }
      }
    }
    if (testAdversarial && uploadList && FAWN_BINARY && FAWN_DOE_LIB) {
      arms.push(await arm('fawn-doe-upload-adversarial-1byte', ...urls.twoOriginsFlippedB,
        'Fawn on Doe, two origins, B flips 1 byte of the listed weight buffer and must NOT join A\'s shared handle', 'adversarial-1byte',
        { binary: FAWN_BINARY, args: fawnArgs('doe'), fawn: true, share: false, flipWord: 1024, env: { DOE_SHARED_UPLOAD_LIST: uploadList } }));
      arms.push(await arm('fawn-doe-upload-cow-isolation', ...urls.twoOrigins,
        'Fawn on Doe, two origins, both join shared handle then A writes via queue.writeBuffer triggering CoW while B stays bit-exact', 'cow-isolation',
        { binary: FAWN_BINARY, args: fawnArgs('doe'), fawn: true, share: false, mutateWord: 1024, env: { DOE_SHARED_UPLOAD_LIST: uploadList } }));
    }
  } finally {
    server?.close();
    winSampler?.close();
    winSampler = null;
  }

  const { exitCode } = evaluateRun(arms, MIB);

  const report = {
    schema: 'fawn.shared-weights-browser-fixture/v1',
    timestamp: new Date().toISOString(),
    platform: process.platform,
    weightMiB: MIB,
    stepsPerPhase: STEPS,
    measure: IS_WIN
      ? 'Windows GPU process PrivateMemorySize64 (MiB), with WorkingSet64 and OS system-wide CommitTotal (GetPerformanceInfo) reported separately'
      : 'GPU process footprint (macOS footprint tool), MiB',
    // What the Fawn arms ran on: the caller's description of the build, plus a hash of the Doe library actually loaded.
    fawnBuild: FAWN_BINARY && FAWN_DOE_LIB ? { ...JSON.parse(process.env.FAWN_BUILD_JSON || '{}'), binary: FAWN_BINARY, doeLibrary: FAWN_DOE_LIB,
      doeLibrarySha256: createHash('sha256').update(fs.readFileSync(FAWN_DOE_LIB)).digest('hex') } : null,
    arms,
    notRun: FAWN_BINARY && FAWN_DOE_LIB ? [] : [
      { name: 'fawn-doe-sharing-off', reason: 'needs a Fawn Chromium build with patches/*-fawn-shared-buffers.patch', expect: 'two native weight allocations; B continues after A is destroyed' },
      { name: 'fawn-doe-sharing-on', reason: 'needs a Fawn Chromium build with patches/*-fawn-shared-buffers.patch',
        expect: 'one native weight allocation on the same build as sharing-off; B keeps matching the reference on its original device after A is destroyed' },
      { name: 'fawn-dawn-two-origins', reason: 'needs the same Fawn Chromium build' }],
  };
  const out = process.argv[2] || path.join(here, 'stock-arms-receipt.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 1));
  for (const a of arms) console.log(a.name, a.ending, a.error ? `ERROR ${a.error}` : JSON.stringify({ afterA: a.afterAMiB, bOpen: a.afterBOpenedNotLoadedMiB, peak: a.peak?.mib, afterB: a.afterBMiB,
    addedByB: a.addedByBMiB, sysCommitAddedByB: a.sysCommitAddedByBMiB, sharedUploads: a.sharedUploads, before: a.nativeBeforeSharing, sharing: a.sharing, afterSharingMiB: a.afterSharingMiB,
    after: a.nativeAfter, A: a.stepsA?.ok, B: a.stepsB?.ok, BafterA: a.stepsBAfterADestroyed ?? a.stepsBAfterAClosed, midRun: a.midRun, verdict: a.verdict,
    afterAGone: a.afterADestroyedMiB ?? a.afterAClosedMiB, nativeAfterAGone: a.nativeAfterAGone, pass: a.pass }));
  process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
