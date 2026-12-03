import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';

const TEST_DIR = '/Volumes/MACOS/tmp/fawn-late-attach-test';
const HTML_PATH = path.join(TEST_DIR, 'index.html');
const CONTENT_SHELL = '/Volumes/MACOS/fawn-chromium-158/src/out/fawn_ckpt/Content Shell.app/Contents/MacOS/Content Shell';
const STOCK_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BUNDLED_DOE_LIB = '/Volumes/MACOS/fawn-chromium-158/src/out/fawn_ckpt/Content Shell.app/Contents/Frameworks/Content Shell Framework.framework/Versions/C/Libraries/libwebgpu_doe_c.dylib';
const STEPS = 6;
const PACE_MS = Number(process.env.DEMO_PACE_MS || 0);
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

function startServer() {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/index.html` });
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

function checkLsofForDoe(libPath) {
  try {
    const out = execSync(`lsof 2>/dev/null | grep -F "${libPath}" || true`, {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    return out ? out.split('\n') : [];
  } catch {
    return [];
  }
}

async function runLateAttachArm({ name, binary, args, checkDoePath = null }) {
  const stderrLines = [];
  let wsUrl = null;

  const proc = spawn(binary, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TMPDIR: '/Volumes/MACOS/tmp' },
  });

  const wsReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for DevTools wsUrl')), 25000);
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (!line) continue;
        stderrLines.push(line);
        const m = line.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m && !wsUrl) {
          wsUrl = m[1];
          clearTimeout(timer);
          resolve(wsUrl);
        }
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      if (!wsUrl) {
        clearTimeout(timer);
        reject(new Error(`Browser exited (${code}) before DevTools ready`));
      }
    });
  });

  let cdp = null;
  const armReport = {
    name,
    binary,
    sandboxed: !args.includes('--no-sandbox'),
    blinkFawnFeatureEnabled: args.some((a) => a.includes('FawnCommandBatch')),
    doeLsofLines: [],
    pass: false,
    reason: null,
  };

  try {
    const url = await wsReady;
    cdp = new CDPClient(url);
    await cdp.connect();

    // Find the loaded page target and attach to it.
    let pageTarget = null;
    for (let i = 0; i < 40; i++) {
      const { targetInfos } = await cdp.send('Target.getTargets');
      pageTarget = targetInfos.find((t) => t.type === 'page' && t.url.includes('/index.html'));
      if (pageTarget) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!pageTarget) throw new Error('Could not find unmodified page target');

    const { sessionId } = await cdp.send('Target.attachToTarget', {
      targetId: pageTarget.targetId,
      flatten: true,
    });

    const evalPage = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      }, sessionId);
      if (res.exceptionDetails) {
        throw new Error('Page eval exception: ' + JSON.stringify(res.exceptionDetails));
      }
      return res.result?.value;
    };

    // Wait for unmodified page to finish seeding its GPU texture BEFORE late attach!
    let simInfo = null;
    for (let i = 0; i < 60; i++) {
      const state = await evalPage(`(() => window.__sim ? {
        seedHash: window.__sim.seedHash,
        liveTextureUsage: window.__sim.liveTextureUsage,
        hasPageFawnApi: window.__sim.hasPageFawnApi,
        adapterInfo: window.__sim.adapterInfo,
      } : (window.__simError ? { error: window.__simError } : null))()`);
      if (state?.error) throw new Error('Page boot error: ' + state.error);
      if (state) {
        simInfo = state;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!simInfo) throw new Error('Timed out waiting for unmodified page to seed GPU texture');

    armReport.pageInfo = simInfo;
    if (checkDoePath) {
      armReport.doeLsofLines = checkLsofForDoe(checkDoePath);
    }

    // Ensure GPU queue is idle at the exact attach point.
    await evalPage('window.__sim.waitIdle()');

    // Helper to call browser-owned late-attach CDP command (outside the page!).
    const lateAttach = async (operation, token) => {
      try {
        const res = await cdp.send('Browser.fawnLateAttachCheckpoint', { operation, token });
        return { cdpError: null, ...res };
      } catch (err) {
        return { cdpError: err.message, ok: false, textureCount: 0, message: err.message };
      }
    };

    // 1. Mid-session browser-owned CAPTURE (operation=1, token=1).
    await sleep(PACE_MS * 2);
    const cap = await lateAttach(1, 1);
    armReport.capture = cap;
    if (!cap.ok) {
      armReport.reason = 'refused: ' + (cap.message || cap.cdpError);
      // Verify live texture is untouched after refusal.
      armReport.postRefusalHash = await evalPage('window.__sim.hash()');
      armReport.untouchedOnRefusal = armReport.postRefusalHash === simInfo.seedHash;
      return armReport;
    }

    // 2. Advance unmodified page 6 steps -> baselineHashes.
    await evalPage(`window.__sim.setPhase('BASELINE: advancing 6 GPU steps...')`);
    const baselineHashes = [];
    for (let s = 0; s < STEPS; s++) {
      baselineHashes.push(await evalPage(`window.__sim.step(${s}, 'BASE ')`));
      await sleep(PACE_MS);
    }
    armReport.baselineHashes = baselineHashes;

    // 3. Control 1: skip restore and advance 6 more steps -> must diverge on all 6.
    await evalPage(`window.__sim.setPhase('CONTROL (no restore): diverging...', 'drift')`);
    const skipRestoreHashes = [];
    for (let s = 0; s < STEPS; s++) {
      skipRestoreHashes.push(await evalPage(`window.__sim.step(${s}, 'DRIFT')`));
      await sleep(PACE_MS);
    }
    armReport.skipRestoreHashes = skipRestoreHashes;
    armReport.skipRestoreDivergedAllSix = skipRestoreHashes.every((h, i) => h !== baselineHashes[i]);

    // 4. Refusal control: unknown token (99) must fail and leave live texture untouched.
    const preRefusalHash = await evalPage('window.__sim.hash()');
    const badToken = await lateAttach(2, 99);
    const postRefusalHash = await evalPage('window.__sim.hash()');
    armReport.refusalControl = {
      badToken,
      preRefusalHash,
      postRefusalHash,
      untouchedOnRefusal: preRefusalHash === postRefusalHash,
    };

    // 5. Mid-session browser-owned IN-PLACE RESTORE (operation=2, token=1).
    await evalPage('window.__sim.waitIdle()');
    const restore = await lateAttach(2, 1);
    armReport.restore = restore;
    if (!restore.ok) {
      armReport.reason = 'restore failed: ' + restore.message;
      return armReport;
    }
    await evalPage(`window.__sim.setPhase('RESTORED IN PLACE by Fawn + Doe!', 'restore')`);
    await evalPage('window.__sim.hash()');
    await sleep(PACE_MS * 3);

    // 6. Advance unmodified page 6 steps -> must match baseline bit-for-bit on all 6!
    const restoredHashes = [];
    for (let s = 0; s < STEPS; s++) {
      restoredHashes.push(await evalPage(`window.__sim.step(${s}, 'RPLY ')`));
      await sleep(PACE_MS);
    }
    armReport.restoredHashes = restoredHashes;
    armReport.allSixMatch = restoredHashes.every((h, i) => h === baselineHashes[i]);
    if (armReport.allSixMatch) {
      await evalPage(`window.__sim.setPhase('PASS: 6/6 BIT-EXACT REPLAY (0 copy flags)', 'restore')`);
      await sleep(PACE_MS * 4);
    }

    // 7. Release checkpoint (operation=3, token=1).
    armReport.release = await lateAttach(3, 1);

    armReport.pass =
      !simInfo.hasPageFawnApi &&
      simInfo.liveTextureUsage === 12 &&
      armReport.sandboxed &&
      armReport.allSixMatch &&
      armReport.skipRestoreDivergedAllSix &&
      !badToken.ok &&
      armReport.refusalControl.untouchedOnRefusal &&
      armReport.release.ok;
  } catch (err) {
    armReport.reason = 'error: ' + (err?.message || String(err));
    armReport.stderrTail = stderrLines.slice(-25);
  } finally {
    cdp?.close();
    try { proc.kill('SIGTERM'); } catch {}
    await new Promise((r) => setTimeout(r, 600));
    try { proc.kill('SIGKILL'); } catch {}
  }
  return armReport;
}

async function main() {
  const { server, url } = await startServer();
  const profileBase = '/Volumes/MACOS/tmp/fawn-late-attach-profiles';
  fs.rmSync(profileBase, { recursive: true, force: true });
  fs.mkdirSync(profileBase, { recursive: true });

  const arms = [];

  console.log('Arm 1: Sandboxed Content Shell + Doe (NO Fawn Blink flag, unmodified page)...');
  arms.push(await runLateAttachArm({
    name: 'fawn_doe_unmodified_late_attach_sandboxed',
    binary: CONTENT_SHELL,
    args: [
      '--use-webgpu-runtime=doe',
      `--doe-webgpu-library-path=${BUNDLED_DOE_LIB}`,
      '--enable-unsafe-webgpu',
      '--content-shell-host-window-size=900x560',
      '--remote-debugging-port=0',
      '--enable-logging=stderr',
      `--user-data-dir=${path.join(profileBase, 'doe')}`,
      url,
    ],
    checkDoePath: BUNDLED_DOE_LIB,
  }));

  console.log('Arm 2: Sandboxed Content Shell + Dawn (unmodified page)...');
  arms.push(await runLateAttachArm({
    name: 'fawn_dawn_unmodified_late_attach_sandboxed',
    binary: CONTENT_SHELL,
    args: [
      '--use-webgpu-runtime=dawn',
      '--enable-unsafe-webgpu',
      '--remote-debugging-port=0',
      '--enable-logging=stderr',
      `--user-data-dir=${path.join(profileBase, 'dawn')}`,
      url,
    ],
  }));

  console.log('Arm 3: Stock Chrome 158 (unmodified page)...');
  arms.push(await runLateAttachArm({
    name: 'stock_chrome_unmodified_late_attach_sandboxed',
    binary: STOCK_CHROME,
    args: [
      '--headless=new',
      '--enable-unsafe-webgpu',
      '--remote-debugging-port=0',
      '--enable-logging=stderr',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${path.join(profileBase, 'chrome')}`,
      url,
    ],
  }));

  server.close();
  const receipt = {
    timestamp: new Date().toISOString(),
    pagePath: HTML_PATH,
    doeLib: BUNDLED_DOE_LIB,
    arms,
  };
  const outPath = path.join(TEST_DIR, 'late-attach-receipt.json');
  fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2));
  console.log('Wrote receipt to', outPath);
  for (const arm of arms) {
    console.log('\n=== ' + arm.name + ' ===');
    console.log(JSON.stringify(arm, null, 2));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
