// Two-origin shared-weights fixture, stock-browser arms. Usage:
//   PLAYWRIGHT=/path/to/playwright/index.mjs node run-two-origin.mjs [out.json]
// Each arm launches its own browser, loads the fixture in two tabs, and records the GPU
// process footprint: after A loads, the peak while B loads, after B loads, and after A's
// device is destroyed. The Fawn arm is added once the browser-side share call exists.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SCRATCH = process.env.SCRATCH || '/Volumes/MACOS/tmp/shared-weights-browser';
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

async function launch(name) {
  const profile = path.join(SCRATCH, `profile-${name}`);
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const endpoint = await new Promise((resolve, reject) => {
    let buffered = '';
    const timer = setTimeout(() => reject(new Error('browser did not report a debugging endpoint')), 30000);
    child.stderr.on('data', (chunk) => {
      buffered += chunk;
      const match = buffered.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  const browser = await chromium.connectOverCDP(endpoint);
  const version = browser.version();
  const close = async () => { await browser.close().catch(() => {}); child.kill('SIGTERM'); await sleep(500); fs.rmSync(profile, { recursive: true, force: true }); };
  return { browser, context: browser.contexts()[0], pid: child.pid, version, close };
}

async function arm(name, urlA, urlB, note) {
  const run = await launch(name);
  const result = { name, note, browser: run.version, urlA, urlB };
  try {
    const pageA = await run.context.newPage();
    await pageA.goto(urlA);
    await pageA.waitForFunction(() => window.fixture);
    const gpu = gpuProcess(run.pid);
    if (!gpu) throw new Error('GPU process not found');
    result.baseMiB = await settled(gpu);
    result.loadA = await pageA.evaluate(() => window.fixture.load());
    result.afterAMiB = await settled(gpu);

    const pageB = await run.context.newPage();
    await pageB.goto(urlB);
    await pageB.waitForFunction(() => window.fixture);
    let peak = 0, sampling = true;
    const sampler = (async () => { while (sampling) { peak = Math.max(peak, footprintMiB(gpu)); await sleep(40); } })();
    result.loadB = await pageB.evaluate(() => window.fixture.load());
    sampling = false; await sampler;
    result.peakDuringBLoadMiB = peak;
    result.afterBMiB = await settled(gpu);

    result.stepsA = await pageA.evaluate((n) => window.fixture.step(n), STEPS);
    result.stepsB = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
    result.destroyA = await pageA.evaluate(() => window.fixture.destroyDevice());
    result.stepsBAfterADestroyed = await pageB.evaluate((n) => window.fixture.step(n), STEPS);
    result.afterADestroyedMiB = await settled(gpu);
    result.addedByBMiB = result.afterBMiB - result.afterAMiB;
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
for (let repeat = 0; repeat < REPEATS; repeat++) {
  // 127.0.0.1 and localhost are different origins and different sites served by one server.
  arms.push(await arm('stock-two-origins', `http://127.0.0.1:${port}/${query(0x1234567)}`, `http://localhost:${port}/${query(0x89abcdef)}`,
    'stock Chrome, two origins, one device each'));
  arms.push(await arm('stock-shared-worker', `http://127.0.0.1:${port}/${query(0x1234567, '&mode=shared-worker')}`, `http://127.0.0.1:${port}/${query(0x89abcdef, '&mode=shared-worker')}`,
    'stock Chrome, one origin, both tabs use one shared worker holding one device and one copy'));
}
server.close();

const report = { schema: 'fawn.shared-weights-browser-fixture/v1', timestamp: new Date().toISOString(), weightMiB: MIB, stepsPerPhase: STEPS,
  measure: 'GPU process footprint (macOS footprint tool), MiB', arms,
  notRun: [{ name: 'fawn-doe-two-origins', reason: 'needs the browser-side share call in the Fawn Chromium build' },
    { name: 'fawn-dawn-two-origins', reason: 'needs the Fawn Chromium build' }] };
const out = process.argv[2] || path.join(here, 'stock-arms-receipt.json');
fs.writeFileSync(out, JSON.stringify(report, null, 1));
for (const a of arms) console.log(a.name, a.error ? `ERROR ${a.error}` : JSON.stringify({ base: a.baseMiB, afterA: a.afterAMiB, peakB: a.peakDuringBLoadMiB, afterB: a.afterBMiB, addedByB: a.addedByBMiB,
  A: a.stepsA?.ok, B: a.stepsB?.ok, BafterAdestroyed: a.stepsBAfterADestroyed, adapter: a.loadA?.adapter, loadB: a.loadB?.ok ?? a.loadB }));
