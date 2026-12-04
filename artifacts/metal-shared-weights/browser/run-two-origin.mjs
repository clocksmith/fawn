// Two-origin shared-weights fixture, stock-browser arms. Usage:
//   PLAYWRIGHT=/path/to/playwright/index.mjs node run-two-origin.mjs [out.json]
// Each arm launches its own browser, loads the fixture in two tabs, and records the GPU
// process footprint: after A loads, the peak while B loads, after B loads, and after A's
// device is destroyed. The Fawn arm is added once the browser-side share call exists.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SCRATCH = process.env.SCRATCH || path.join(os.tmpdir(), 'shared-weights-browser');
const MIB = Number(process.env.WEIGHT_MIB || 96);
const STEPS = 8;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

function gpuProcess(browserPid) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
  const row = rows.find((line) => line.trim().split(/\s+/)[1] === String(browserPid) && line.includes('--type=gpu-process'));
  return row ? Number(row.trim().split(/\s+/)[0]) : null;
}

function footprintMiB(pid) {
  const text = execFileSync('footprint', [String(pid)], { encoding: 'utf8' });
  const match = text.match(/Footprint:\s+([\d.]+)\s+(KB|MB|GB)/);
  if (!match) throw new Error('footprint output not understood');
  return Number(match[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[match[2]];
}

async function settled(pid) { // Metal frees asynchronously; wait for three readings within 2 MiB.
  const readings = [footprintMiB(pid)];
  for (let tries = 0; tries < 40; tries++) {
    await sleep(700);
    readings.push(footprintMiB(pid));
    const last = readings.slice(-3);
    if (last.length === 3 && Math.max(...last) - Math.min(...last) < 2) return last[2];
  }
  return readings.at(-1);
}

async function launch(name, spec = {}) {
  const profile = path.join(SCRATCH, `profile-${name}`);
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(spec.binary || CHROME, [...(spec.args || ['--headless=new']), '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const stderr = [];
  const endpoint = await new Promise((resolve, reject) => {
    let buffered = '';
    const timer = setTimeout(() => reject(new Error('browser did not report a debugging endpoint')), 30000);
    child.stderr.on('data', (chunk) => {
      buffered += chunk;
      stderr.push(String(chunk));
      const match = buffered.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  const browser = await chromium.connectOverCDP(endpoint);
  const version = browser.version();
  const close = async () => { await browser.close().catch(() => {}); child.kill('SIGTERM'); await sleep(500); fs.rmSync(profile, { recursive: true, force: true }); };
  return { browser, context: browser.contexts()[0], pid: child.pid, version, close, stderr: () => stderr.join('') };
}

// ending: 'destroy-device' calls device.destroy() from A; 'close-tab' closes A's tab the ordinary way.
async function arm(name, urlA, urlB, note, ending, spec = {}) {
  const run = await launch(name, spec);
  const result = { name, note, ending, browser: run.version, urlA, urlB };
  try {
    const pageA = await run.context.newPage();
    await pageA.goto(urlA);
    await pageA.waitForFunction(() => window.fixture);
    const gpu = gpuProcess(run.pid);
    if (!gpu) throw new Error('GPU process not found');
    result.baseMiB = await settled(gpu);
    result.loadA = await pageA.evaluate(() => window.fixture.load());
    result.afterAMiB = await settled(gpu);

    // Sample across opening B's tab: a new renderer can move GPU-process memory before any upload.
    let openPeak = 0, openSampling = true;
    const openSampler = (async () => { while (openSampling) { openPeak = Math.max(openPeak, footprintMiB(gpu)); await sleep(25); } })();
    const pageB = await run.context.newPage();
    await pageB.goto(urlB);
    await pageB.waitForFunction(() => window.fixture);
    await sleep(1500);
    openSampling = false; await openSampler;
    result.peakWhileOpeningBMiB = openPeak;
    // Control: B's tab is open and idle, before it asks for a device or uploads anything.
    result.afterBOpenedNotLoadedMiB = await settled(gpu);
    const samples = []; let sampling = true;
    const sampler = (async () => { while (sampling) { samples.push({ atMs: Date.now(), mib: footprintMiB(gpu) }); await sleep(25); } })();
    result.loadB = await pageB.evaluate(() => window.fixture.load());
    const loadEndMs = Date.now();
    await sleep(1500); // Keep sampling briefly: the spike can land after load() resolves.
    sampling = false; await sampler;
    const peak = samples.reduce((best, sample) => (sample.mib > best.mib ? sample : best), samples[0]);
    const marks = result.loadB?.marks ?? {};
    const phases = [['deviceOpen', 'opening the device'], ['bufferCreated', 'creating the buffer'], ['hostFilled', 'filling the host copy'],
      ['writeReturned', 'the queue write call'], ['uploadDone', 'waiting for the upload to finish'], ['sessionOpen', 'opening the session']];
    let phase = peak.atMs > loadEndMs ? 'after load() returned' : 'after the last mark';
    if (marks.start !== undefined && peak.atMs < marks.start) phase = 'before load() started (no rise during load)';
    else for (const [key, label] of phases) if (marks[key] !== undefined && peak.atMs <= marks[key]) { phase = `during ${label}`; break; }
    result.peakDuringBLoadMiB = peak.mib;
    result.peak = { mib: peak.mib, msAfterLoadStart: Math.round(peak.atMs - (marks.start ?? samples[0].atMs)), phase, sampleCount: samples.length };
    result.loadBMs = marks.sessionOpen !== undefined ? Math.round(marks.sessionOpen - marks.start) : null;
    result.afterBMiB = await settled(gpu);

    if (spec.fawn) {
      // Browser-side only: neither page is told. Counts the native allocations behind
      // the weight-sized buffers, then (sharing on) asks Fawn to pair identical ones.
      const cdp = await run.browser.newBrowserCDPSession();
      const ask = (share) => cdp.send('Browser.fawnShareIdenticalBuffers', { minBytes: MIB << 20, share })
        .catch((error) => ({ ok: false, message: String(error?.message || error) }));
      result.nativeBeforeSharing = await ask(false);
      if (spec.share) {
        // The runtime refuses a device with unfinished work, so allow a few tries.
        for (let tries = 0; tries < 5; tries++) {
          result.sharing = await ask(true);
          if (result.sharing.adopted > 0) break;
          await sleep(500);
        }
        result.afterSharingMiB = await settled(gpu);
        result.returnedBySharingMiB = result.afterBMiB - result.afterSharingMiB;
      }
      result.nativeAfter = await ask(false);
      result.runtimeAbiMismatchLogged = /runtime_abi_(mismatch|unverifiable)/.test(run.stderr());
      spec.count = ask;
    }

    result.stepsA = await pageA.evaluate((n) => window.fixture.step(n), STEPS);
    result.stepsB = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
    if (ending === 'close-tab') {
      await pageA.close();
      await sleep(1000);
      result.stepsBAfterAClosed = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
      result.afterAClosedMiB = await settled(gpu);
    } else {
      result.destroyA = await pageA.evaluate(() => window.fixture.destroyDevice());
      result.stepsBAfterADestroyed = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
      result.afterADestroyedMiB = await settled(gpu);
    }
    if (spec.count) result.nativeAfterAGone = await spec.count(false);
    result.addedByBMiB = result.afterBMiB - result.afterBOpenedNotLoadedMiB;
    result.addedByOpeningBMiB = result.afterBOpenedNotLoadedMiB - result.afterAMiB;
    result.peakAboveSettledMiB = result.peakDuringBLoadMiB - result.afterBMiB;
    result.gpuProcessAlive = gpuProcess(run.pid) === gpu;
  } catch (error) {
    result.error = String(error?.message || error);
  } finally {
    await run.close();
  }
  return result;
}

const { server, port } = await serve();
const query = (seed, extra = '') => `index.html?mib=${MIB}&seed=${seed}${extra}`;
const arms = [];
const REPEATS = Number(process.env.REPEATS || 3);
const urls = {
  twoOrigins: [`http://127.0.0.1:${port}/${query(0x1234567)}`, `http://localhost:${port}/${query(0x89abcdef)}`],
  sharedWorker: [`http://127.0.0.1:${port}/${query(0x1234567, '&mode=shared-worker')}`, `http://127.0.0.1:${port}/${query(0x89abcdef, '&mode=shared-worker')}`],
};
// Fawn arms run when FAWN_BINARY names a Fawn Chromium build and FAWN_DOE_LIB its Doe library.
// Sharing off and on use the same binary, library and switches; only the browser-side call differs.
const FAWN_BINARY = process.env.FAWN_BINARY;
const FAWN_DOE_LIB = process.env.FAWN_DOE_LIB;
const fawnArgs = (runtime) => [...(process.env.FAWN_HEADLESS === '0' ? [] : ['--headless=new']), `--use-webgpu-runtime=${runtime}`,
  ...(runtime === 'doe' ? [`--doe-webgpu-library-path=${FAWN_DOE_LIB}`] : []), '--enable-unsafe-webgpu', '--enable-logging=stderr'];
for (let repeat = 0; repeat < REPEATS; repeat++) {
  for (const ending of ['destroy-device', 'close-tab']) {
    if (process.env.SKIP_STOCK !== '1') {
      // 127.0.0.1 and localhost are different origins and different sites served by one server.
      arms.push(await arm('stock-two-origins', ...urls.twoOrigins, 'stock Chrome, two origins, one device each', ending));
      arms.push(await arm('stock-shared-worker', ...urls.sharedWorker,
        'stock Chrome, one origin, both tabs use one shared worker holding one device and one copy', ending));
    }
    if (FAWN_BINARY && FAWN_DOE_LIB) {
      arms.push(await arm('fawn-doe-sharing-off', ...urls.twoOrigins, 'Fawn on Doe, two origins, one device each, nothing shared', ending,
        { binary: FAWN_BINARY, args: fawnArgs('doe'), fawn: true, share: false }));
      arms.push(await arm('fawn-doe-sharing-on', ...urls.twoOrigins, 'Fawn on Doe, two origins, one device each, identical buffers shared by the browser', ending,
        { binary: FAWN_BINARY, args: fawnArgs('doe'), fawn: true, share: true }));
      arms.push(await arm('fawn-dawn-two-origins', ...urls.twoOrigins, 'the same Fawn binary on Dawn; the sharing call is expected to find nothing', ending,
        { binary: FAWN_BINARY, args: fawnArgs('dawn'), fawn: true, share: true }));
    }
  }
}
server.close();

const report = { schema: 'fawn.shared-weights-browser-fixture/v1', timestamp: new Date().toISOString(), weightMiB: MIB, stepsPerPhase: STEPS,
  measure: 'GPU process footprint (macOS footprint tool), MiB',
  // What the Fawn arms ran on: the caller's description of the build, plus a hash of the Doe library actually loaded.
  fawnBuild: FAWN_BINARY && FAWN_DOE_LIB ? { ...JSON.parse(process.env.FAWN_BUILD_JSON || '{}'), binary: FAWN_BINARY, doeLibrary: FAWN_DOE_LIB,
    doeLibrarySha256: (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(FAWN_DOE_LIB)).digest('hex') } : null,
  arms,
  notRun: FAWN_BINARY && FAWN_DOE_LIB ? [] : [
    { name: 'fawn-doe-sharing-off', reason: 'needs a Fawn Chromium build with patches/*-fawn-shared-buffers.patch', expect: 'two native weight allocations; B continues after A is destroyed' },
    { name: 'fawn-doe-sharing-on', reason: 'needs a Fawn Chromium build with patches/*-fawn-shared-buffers.patch',
      expect: 'one native weight allocation on the same build as sharing-off; B keeps matching the reference on its original device after A is destroyed' },
    { name: 'fawn-dawn-two-origins', reason: 'needs the same Fawn Chromium build' }] };
// The bar for the sharing-on arm, stated where the numbers are.
for (const a of arms) {
  if (a.name !== 'fawn-doe-sharing-on' || a.error) continue;
  const bAfter = a.stepsBAfterADestroyed ?? a.stepsBAfterAClosed;
  a.verdict = { twoAllocationsBefore: a.nativeBeforeSharing?.allocations === 2, oneAllocationAfter: a.nativeAfter?.allocations === 1,
    bothCorrectAfterSharing: a.stepsA?.ok === true && a.stepsB?.ok === true, bCorrectAfterAGone: bAfter?.ok === true,
    oneAllocationAfterAGone: a.nativeAfterAGone?.allocations === 1, noAbiMismatchLogged: a.runtimeAbiMismatchLogged === false };
  a.pass = Object.values(a.verdict).every(Boolean);
}
const out = process.argv[2] || path.join(here, 'stock-arms-receipt.json');
fs.writeFileSync(out, JSON.stringify(report, null, 1));
for (const a of arms) console.log(a.name, a.ending, a.error ? `ERROR ${a.error}` : JSON.stringify({ afterA: a.afterAMiB, bOpen: a.afterBOpenedNotLoadedMiB, peak: a.peak?.mib, afterB: a.afterBMiB,
  addedByB: a.addedByBMiB, before: a.nativeBeforeSharing, sharing: a.sharing, afterSharingMiB: a.afterSharingMiB, after: a.nativeAfter, A: a.stepsA?.ok, B: a.stepsB?.ok,
  BafterA: a.stepsBAfterADestroyed ?? a.stepsBAfterAClosed, afterAGone: a.afterADestroyedMiB ?? a.afterAClosedMiB, nativeAfterAGone: a.nativeAfterAGone, pass: a.pass }));
