// Two unmodified public WebLLM sites on different origins load the same model
// in one Fawn browser. Nothing is injected into either site. The browser is
// then asked, over DevTools, to share byte-identical buffers between them.
//
//   PLAYWRIGHT=/path/to/playwright/index.mjs FAWN_REAL_BINARY=... FAWN_DOE_LIB=... \
//     node run-real-model.mjs [out.json]
//
// Arms (ARMS): doe-sharing-off, doe-sharing-on, doe-upload-sharing, dawn (same binary), and
// stock-chrome (CHROME_BINARY, an unmodified Chrome). MODEL picks a model both sites offer.
// MIN_BYTES sets the smallest buffer the browser considers (default 65536).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserIdentities, launch, verifyStockProtocol } from './real-model-launch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { FAWN_DOE_LIB, SINGLE_SITE } = process.env;
const SCRATCH = process.env.SCRATCH || path.join(os.tmpdir(), 'shared-weights-real-model');
const MIN_BYTES = Number(process.env.MIN_BYTES || 65536);
// Site A's own temperature setting; 0 makes its replies comparable between arms. FIRST picks which site loads first.
const TEMPERATURE = process.env.SITE_A_TEMPERATURE === undefined ? null : Number(process.env.SITE_A_TEMPERATURE);
const FIRST = process.env.FIRST === 'B' ? 'B' : 'A';
const ARMS = (process.env.ARMS || 'doe-sharing-off,dawn').split(',');
const validArms = ['stock-chrome', 'dawn', 'doe-sharing-off', 'doe-sharing-on', 'doe-upload-sharing'];
for (const name of ARMS) {
  if (!validArms.includes(name)) throw new Error(`unknown arm: ${name}`);
}
if (ARMS.includes('doe-upload-sharing') && !process.env.FAWN_UPLOAD_LIST) {
  throw new Error('doe-upload-sharing requires FAWN_UPLOAD_LIST for the selected public model');
}
if (SINGLE_SITE && (!['A', 'B'].includes(SINGLE_SITE) || ARMS.length !== 1 || ARMS[0] !== 'stock-chrome' || !process.env.CONCURRENT_PROMPT)) {
  throw new Error('SINGLE_SITE=A or B requires ARMS=stock-chrome and CONCURRENT_PROMPT');
}
const identities = browserIdentities(ARMS, process.env);
const usesDoe = ARMS.some((name) => name.startsWith('doe-'));
if (usesDoe && !FAWN_DOE_LIB) throw new Error('set FAWN_DOE_LIB for Doe arms');
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
// MODEL must be offered by both sites. LOAD_TIMEOUT_S covers each site's download and first reply.
const MODEL = process.env.MODEL || 'SmolLM2-360M-Instruct-q4f32_1-MLC';
// CONCURRENT_PROMPT, when set, is sent to both sites at once after both have loaded.
const CONCURRENT_PROMPT = process.env.CONCURRENT_PROMPT || null;
const LOAD_TIMEOUT_MS = Number(process.env.LOAD_TIMEOUT_S || 900) * 1000;
const SITES = { A: 'https://chat.webllm.ai/', B: 'https://ebenezerdon.github.io/simple-webllm-chat/' };
const PROMPTS = ['Say hi in three words.', 'Name two primary colors.', 'What is two plus two?', 'Name one planet.'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...parts) => console.error(new Date().toISOString().slice(11, 19), ...parts);

function gpuProcess(browserPid) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
  const row = rows.find((line) => line.trim().split(/\s+/)[1] === String(browserPid) && line.includes('--type=gpu-process'));
  return row ? Number(row.trim().split(/\s+/)[0]) : null;
}
// Every process of one browser: the browser itself and its children (GPU, renderers, utilities).
function browserTreeMiB(browserPid) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const pids = [browserPid, ...rows.filter((row) => row[1] === browserPid).map((row) => row[0])];
  let total = 0;
  for (const pid of pids) { try { total += footprintMiB(pid); } catch { /* the process ended between ps and footprint */ } }
  return Math.round(total);
}
function footprintMiB(pid) {
  // Bytes, because the default output rounds anything over a gigabyte to a whole number of GB.
  const match = execFileSync('footprint', ['-f', 'bytes', String(pid)], { encoding: 'utf8' }).match(/Footprint:\s+(\d+)\s+B\b/);
  if (!match) throw new Error('footprint output not understood');
  return Math.round(Number(match[1]) / 1048576);
}
async function settled(pid) {
  const readings = [footprintMiB(pid)];
  for (let tries = 0; tries < 40; tries++) {
    await sleep(700);
    readings.push(footprintMiB(pid));
    const last = readings.slice(-3);
    if (last.length === 3 && Math.max(...last) - Math.min(...last) < 3) return last[2];
  }
  return readings.at(-1);
}

// Each site through its own controls only.
const siteA = {
  assistantText(page, prompt) {
    // The chat store retains the assistant's raw Markdown as each chunk arrives.
    return page.evaluate((prompt) => {
      const state = JSON.parse(localStorage.getItem('chat-next-web-store'))?.state;
      const messages = state?.sessions?.[state.currentSessionIndex]?.messages;
      if (!Array.isArray(messages)) throw new Error('site A: missing chat session');
      const user = messages.at(-2), answer = messages.at(-1);
      if (user?.role !== 'user' || user.content !== prompt || answer?.role !== 'assistant') return '';
      if (typeof answer.content !== 'string' || answer.isError) throw new Error('site A: invalid assistant message');
      return answer.content;
    }, prompt);
  },
  async load(page) {
    await page.goto(SITES.A, { waitUntil: 'load', timeout: 120000 });
    await page.waitForTimeout(4000);
    // The profile is reused for the site's model cache; drop earlier conversations so each run starts with an empty chat.
    await page.evaluate(async () => {
      for (const key of Object.keys(localStorage)) if (key !== 'app-config') localStorage.removeItem(key);
      for (const db of await indexedDB.databases()) if (!/cache|model|webllm|mlc/i.test(db.name)) indexedDB.deleteDatabase(db.name);
    });
    await page.evaluate(([model, temperature]) => { const c = JSON.parse(localStorage.getItem('app-config')); c.state.modelConfig.model = model; if (temperature !== null) c.state.modelConfig.temperature = temperature; localStorage.setItem('app-config', JSON.stringify(c)); }, [MODEL, TEMPERATURE]);
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(6000);
    if (!await page.evaluate((model) => document.body.innerText.includes(model), MODEL)) throw new Error('site A does not show the model');
  },
  async ask(page, prompt, captureAnswer) { // The site loads the model on the first prompt.
    const replies = () => page.evaluate(() => (document.body.innerText.match(/Decode:/g) || []).length);
    const failures = () => page.evaluate(() => (document.body.innerText.match(/Empty response generated by LLM/g) || []).length);
    const [before, failedBefore] = await Promise.all([replies(), failures()]);
    const box = page.locator('textarea').first();
    await box.click(); await box.fill(prompt);
    if (await box.inputValue() !== prompt) throw new Error('site A: input differs from requested prompt');
    await page.keyboard.press('Enter');
    const start = Date.now();
    for (;;) { // A reply ends with its "Decode:" speed line; the site reports a failed one as an empty response.
      await sleep(1000);
      if (await replies() > before) break;
      if (await failures() > failedBefore) throw new Error('site A: Empty response generated by LLM');
      if (Date.now() - start > LOAD_TIMEOUT_MS) throw new Error(`site A: no reply in ${LOAD_TIMEOUT_MS / 1000} s`);
    }
    const body = await page.evaluate(() => document.body.innerText);
    const text = body.replace(/\n+/g, ' | ');
    const controls = text.lastIndexOf(' | Edit | Retry | Delete | Copy | ');
    const at = controls < 0 ? -1 : text.lastIndexOf(prompt, controls);
    const turn = at < 0 ? '' : text.slice(at + prompt.length);
    const answer = turn.match(/Copy \| (.*?) \| Prefill:/);
    if (!answer?.[1].trim()) throw new Error('site A: finished turn has no captured reply');
    if (captureAnswer) {
      const raw = await siteA.assistantText(page, prompt);
      if (!raw.trim()) throw new Error('site A: missing raw assistant reply for this prompt');
      captureAnswer(raw);
    }
    return turn;
  },
};
const siteB = {
  assistantText(page, prompt) {
    return page.locator('#output').evaluate((output, prompt) => {
      if (output.querySelector('.error')) throw new Error('site B: reply failed');
      const prefix = `You: ${prompt}\n\nAssistant: `;
      return output.textContent.startsWith(prefix) ? output.textContent.slice(prefix.length) : '';
    }, prompt);
  },
  async load(page) {
    await page.goto(SITES.B, { waitUntil: 'load', timeout: 120000 });
    await page.selectOption('#model-select', MODEL);
    await page.click('#load-model');
    await page.waitForFunction(() => /Model ready/.test(document.getElementById('output').textContent), null, { timeout: LOAD_TIMEOUT_MS, polling: 1000 });
  },
  async ask(page, prompt, captureAnswer) {
    const box = page.locator('#prompt');
    await box.fill(prompt);
    if (await box.inputValue() !== prompt) throw new Error('site B: input differs from requested prompt');
    await page.click('button[type="submit"]');
    // The site enables Send only after the stream finishes or its error handler runs.
    await page.waitForFunction(() => !document.querySelector('#chat-form button[type="submit"]').disabled,
      null, { timeout: LOAD_TIMEOUT_MS });
    const output = page.locator('#output');
    const failure = output.locator('.error');
    if (await failure.count()) throw new Error(`site B: ${await failure.textContent()}`);
    const text = await output.textContent();
    const prefix = `You: ${prompt}\n\nAssistant: `;
    if (!text?.startsWith(prefix) || !text.slice(prefix.length).trim()) throw new Error('site B produced no reply text');
    captureAnswer?.(text.slice(prefix.length));
    return text;
  },
};

async function arm(name) {
  const stock = name === 'stock-chrome'; // An unmodified Chrome (CHROME_BINARY) with its own flags only.
  const identity = stock ? identities.stock : identities.fawn;
  const runtime = stock ? 'stock' : name === 'dawn' ? 'dawn' : 'doe';
  const uploadSharing = name === 'doe-upload-sharing'; // Doe shares listed uploads as they arrive; no call from the browser side.
  const share = name === 'doe-sharing-on';
  const profile = path.join(SCRATCH, `profile-${name}${SINGLE_SITE ? `-site-${SINGLE_SITE}` : ''}`); // Kept between runs so the sites' own model caches are reused.
  fs.mkdirSync(profile, { recursive: true });
  const childEnv = { ...process.env };
  const uploadList = uploadSharing ? fs.realpathSync(process.env.FAWN_UPLOAD_LIST) : null;
  const listSha256 = uploadList ? crypto.createHash('sha256').update(fs.readFileSync(uploadList)).digest('hex') : null;
  delete childEnv.DOE_SHARED_UPLOAD_LIST;
  delete childEnv.DOE_SHARED_UPLOAD_TRACE;
  const traceUploads = runtime === 'doe' && process.env.FAWN_TRACE_UPLOADS === '1';
  if (traceUploads) childEnv.DOE_SHARED_UPLOAD_TRACE = '1';
  if (uploadList) childEnv.DOE_SHARED_UPLOAD_LIST = uploadList;
  const processHandle = launch(identity.binary, [...(process.env.FAWN_HEADLESS === '0' ? [] : ['--headless=new']),
    ...(stock ? [] : [`--use-webgpu-runtime=${runtime}`]),
    ...(runtime === 'doe' ? [`--doe-webgpu-library-path=${FAWN_DOE_LIB}`] : []),
    '--enable-logging=stderr', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', 'about:blank'], childEnv);
  const {child} = processHandle;
  let browser;
  let stage = 'browser launch';
  const result = { name, runtime, share, browser: null, minBytes: MIN_BYTES, events: [], outputs: {}, firstSite: SINGLE_SITE || FIRST, executable: identity, siteATemperature: TEMPERATURE };
  async function measure() {
    const endpoint = await processHandle.endpoint;
    if (stock) await verifyStockProtocol(endpoint);
    browser = await chromium.connectOverCDP(endpoint);
    stage = 'browser baseline';
    const context = browser.contexts()[0];
    result.browser = browser.version();
    const watch = (label, page) => {
      page.on('console', (m) => { if (/error|lost|invalid|validation/i.test(m.text())) result.events.push({ label, kind: 'console', text: m.text().slice(0, 300) }); });
      page.on('pageerror', (e) => result.events.push({ label, kind: 'pageerror', text: String(e).slice(0, 300) }));
    };
    const cdp = await browser.newBrowserCDPSession();
    const ask = async (doShare) => {
      if (stock) return { ok: false, message: 'stock Chrome has no sharing call' };
      for (let tries = 0; ; tries++) {
        const reply = await cdp.send('Browser.fawnShareIdenticalBuffers', { minBytes: MIN_BYTES, share: doShare }).catch((e) => ({ ok: false, message: String(e).slice(0, 200) }));
        if (reply.ok || !doShare || tries >= 4) return reply;
        await sleep(1000);
      }
    };
    const sites = { A: siteA, B: siteB };
    const one = result.firstSite, two = one === 'A' ? 'B' : 'A'; // The memory fields named A and B below mean the first and second site loaded.
    const pages = {};
    // The browser with no site open, so the totals below include what it allocates for itself.
    await sleep(3000);
    result.zeroTabsBrowserMiB = browserTreeMiB(child.pid);
    const gpuAtStart = gpuProcess(child.pid);
    if (gpuAtStart) result.zeroTabsGpuMiB = footprintMiB(gpuAtStart);
    stage = `first site ${one} load and reply`;
    pages[one] = await context.newPage(); watch(one, pages[one]);
    await sites[one].load(pages[one]);
    if (SINGLE_SITE) {
      result.outputs[`${one}1`] = await sites[one].ask(pages[one], PROMPTS[0]);
      stage = `single site ${one} scored reply`;
      let assistantReply;
      await sites[one].ask(pages[one], CONCURRENT_PROMPT, (text) => { assistantReply = text; });
      if (!assistantReply?.trim()) throw new Error(`site ${one}: missing full assistant reply`);
      result.singleSite = { site: one, prompt: CONCURRENT_PROMPT, assistantReply };
      return;
    }
    let gpu = gpuProcess(child.pid);
    if (gpu) result.beforeModelsMiB = await settled(gpu);
    result.outputs[`${one}1`] = await sites[one].ask(pages[one], PROMPTS[0]);
    gpu = gpu || gpuProcess(child.pid);
    if (!gpu) throw new Error('GPU process not found');
    log(name, one, 'answered');
    result.afterAMiB = await settled(gpu);
    result.afterABrowserMiB = browserTreeMiB(child.pid);
    result.nativeAfterA = await ask(false);

    stage = `second site ${two} load and reply`;
    pages[two] = await context.newPage(); watch(two, pages[two]);
    let peak = 0, browserPeak = 0, sampling = true;
    const sampler = (async () => { while (sampling) { peak = Math.max(peak, footprintMiB(gpu)); await sleep(50); } })();
    const browserSampler = (async () => { while (sampling) { browserPeak = Math.max(browserPeak, browserTreeMiB(child.pid)); await sleep(250); } })();
    const loadSamples = Promise.allSettled([sampler, browserSampler]);
    try {
      await sites[two].load(pages[two]);
      result.outputs[`${two}1`] = await sites[two].ask(pages[two], PROMPTS[0]);
    } finally {
      sampling = false;
      for (const sample of await loadSamples) if (sample.status === 'rejected') throw sample.reason;
    }
    result.peakDuringBLoadMiB = peak;
    result.browserPeakDuringBLoadMiB = browserPeak;
    log(name, two, 'answered');
    result.afterBMiB = await settled(gpu);
    result.afterBBrowserMiB = browserTreeMiB(child.pid);
    result.nativeBeforeSharing = await ask(false);

    if (share) {
      result.sharing = await ask(true);
      // A second pass picks up pairs skipped while a device was busy.
      result.sharingSecondPass = await ask(true);
      result.afterSharingMiB = await settled(gpu);
      result.nativeAfterSharing = await ask(false);
      log(name, 'sharing', JSON.stringify(result.sharing), 'footprint', result.afterBMiB, '->', result.afterSharingMiB);
    }
    if (CONCURRENT_PROMPT) {
      stage = 'concurrent replies';
      let both = 0, bothGpu = 0, on = true;
      const started = Date.now();
      const memorySamples = [];
      async function during() {
        while (on) {
          const startMs = Date.now() - started;
          const browserMiB = browserTreeMiB(child.pid);
          const gpuMiB = footprintMiB(gpu);
          memorySamples.push({ startMs, endMs: Date.now() - started, browserMiB, gpuMiB });
          both = Math.max(both, browserMiB);
          bothGpu = Math.max(bothGpu, gpuMiB);
          await sleep(250);
        }
      }
      const timeline = [];
      async function sampleGrowth() {
        const [a, b] = await Promise.all(['A', 'B'].map((site) => sites[site].assistantText(pages[site], CONCURRENT_PROMPT)));
        const sample = [Date.now(), a.length, b.length];
        if (timeline.at(-1)?.[0] === sample[0]) timeline.pop();
        timeline.push(sample);
      }
      await sampleGrowth();
      const growth = (async () => {
        while (on) {
          await sleep(500);
          if (on) await sampleGrowth();
        }
      })();
      const concurrentSamples = Promise.allSettled([during(), growth]);
      const spans = {};
      let replies;
      const assistantReplies = {};
      try {
        replies = await Promise.all([one, two].map(async (k) => {
          const reply = await sites[k].ask(pages[k], CONCURRENT_PROMPT, (answer) => { assistantReplies[k] = answer; })
            .catch((e) => `ERROR ${String(e).slice(0, 200)}`);
          spans[k] = Date.now() - started;
          return reply;
        }));
      } finally {
        on = false;
        for (const sample of await concurrentSamples) if (sample.status === 'rejected') throw sample.reason;
      }
      await sampleGrowth();
      let grewA = 0, grewB = 0, grewBoth = 0;
      for (let i = 1; i < timeline.length; i++) {
        const a = timeline[i][1] > timeline[i - 1][1], b = timeline[i][2] > timeline[i - 1][2];
        grewA += a; grewB += b; grewBoth += a && b;
      }
      result.concurrent = { growthSource: 'current-prompt-assistant-text-utf16/v1', intervals: timeline.length - 1, intervalsAGrew: grewA, intervalsBGrew: grewB, intervalsBothGrew: grewBoth,
        timeline: timeline.map(([t, a, b]) => [t - timeline[0][0], a, b]), timelineStartMs: timeline[0][0] - started, memorySamples,
        prompt: CONCURRENT_PROMPT, assistantReplies, replies: { [one]: replies[0], [two]: replies[1] }, msToReply: spans, browserPeakMiB: both, gpuPeakMiB: bothGpu,
        swapUsedMiBAfter: Number((execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' }).match(/used = ([\d.]+)M/) || [0, 0])[1]) };
      log(name, 'concurrent', JSON.stringify(spans), 'browser peak', both);
    }
    // A longer session after sharing: both sites keep answering.
    stage = 'follow-up replies';
    for (let i = 1; i < PROMPTS.length; i++) {
      for (const k of [one, two]) result.outputs[`${k}${i + 1}`] = await sites[k].ask(pages[k], PROMPTS[i]).catch((e) => `ERROR ${String(e).slice(0, 200)}`);
      log(name, 'round', i + 1, 'done');
    }
    result.afterSessionMiB = await settled(gpu);
    result.nativeAfterSession = await ask(false);

    await pages[one].close();
    await sleep(3000);
    result.outputs[`${two}afterFirstClosed`] = await sites[two].ask(pages[two], PROMPTS[0]).catch((e) => `ERROR ${String(e).slice(0, 200)}`);
    result.afterAClosedMiB = await settled(gpu);
    result.nativeAfterAClosed = await ask(false);
    // Site A's reply text alone, without the timestamps and speeds around it.
    result.siteAReplies = Object.keys(result.outputs).filter((k) => k[0] === 'A').sort().map((k) => (result.outputs[k].match(/Copy \| (.*?) \| Prefill:/) || [null, result.outputs[k]])[1]);
  }
  try {
    await measure();
  } catch (error) {
    result.errorStage = stage;
    result.error = String(error).slice(0, 400);
  } finally {
    await browser?.close().catch(() => {});
    result.processExit = await processHandle.close();
  }
  const stderr = processHandle.stderr();
  if (result.errorStage === 'browser launch') result.launchStderr = stderr;
  result.runtimeAbiMismatchLogged = /runtime_abi_(mismatch|unverifiable)/.test(stderr);
  // Writes that reached a shared read-only buffer, as Doe logged them: a page's valid write turned into an error.
  const refused = {};
  const copied = {}; // Writes that gave the writer a private copy instead.
  for (const line of stderr.split('\n')) {
    const m = line.match(/doe_shared_buffer_(write_refused|private_copy): (path=\S+ size=\d+)/);
    if (m) { const tally = m[1] === 'private_copy' ? copied : refused; tally[m[2]] = (tally[m[2]] || 0) + 1; }
  }
  const sizes = (pattern) => [...stderr.matchAll(pattern)].map((m) => Number(m[1]));
  const first = sizes(/doe_shared_upload: first size=(\d+)/g), joined = sizes(/doe_shared_upload: joined size=(\d+)/g);
  const joinedBytes = joined.reduce((sum, bytes) => sum + bytes, 0);
  result.sharedUploads = { listSha256, joinedBytes, listed: Number((stderr.match(/doe_shared_upload: (\d+) hashes listed/) || [0, 0])[1]), first: first.length, joined: joined.length,
    joinedMiB: Math.round(joinedBytes / 1048576), listUnreadable: /doe_shared_upload: list not readable/.test(stderr) };
  if (traceUploads) { // Every large queue write Doe saw, for building the list.
    result.uploadTrace = { whole: [...stderr.matchAll(/doe_shared_upload_trace: whole sha256=(\w+) size=(\d+)/g)].map((m) => [m[1], Number(m[2])]),
      partial: [...stderr.matchAll(/doe_shared_upload_trace: partial (.*)/g)].map((m) => m[1]) };
  }
  result.sharedWritesRefused = refused;
  result.sharedWritesPrivateCopy = copied;
  result.memoryErrorLines = stderr.split('\n').filter((line) => /out.of.memory|allocation failed|OOM-kill/i.test(line))
    .slice(0, 20).map((line) => line.slice(0, 300));
  result.gpuErrorLines = [...new Set(stderr.split('\n').filter((line) => /validation|sealed|device.*lost|GPUValidationError/i.test(line)).map((line) => line.slice(0, 300)))].slice(0, 40);
  const replies = [...Object.values(result.outputs), ...Object.values(result.concurrent?.replies || {})];
  result.repliesCompleted = !result.error && replies.every((reply) => !reply.startsWith('ERROR '));
  return result;
}

const arms = [];
const out = process.argv[2] || path.join(here, 'real-model-receipt.json');
const fawnBuild = identities.fawn && { ...JSON.parse(process.env.FAWN_BUILD_JSON || '{}'), ...identities.fawn,
  ...(usesDoe && { doeLibrary: FAWN_DOE_LIB, doeLibrarySha256: crypto.createHash('sha256').update(fs.readFileSync(FAWN_DOE_LIB)).digest('hex') }) };
// The receipt is rewritten after every arm, so a run that is cut short keeps the arms it finished.
// armsPlanned lists what was asked for; a receipt with fewer arms than that is an incomplete run.
const writeReport = () => fs.writeFileSync(out, JSON.stringify({ schema: 'fawn.shared-weights-real-model/v1', timestamp: new Date().toISOString(), model: MODEL, sites: SINGLE_SITE ? { [SINGLE_SITE]: SITES[SINGLE_SITE] } : SITES, ...(SINGLE_SITE && { singleSite: SINGLE_SITE }), prompts: SINGLE_SITE ? [PROMPTS[0]] : PROMPTS, concurrentPrompt: CONCURRENT_PROMPT,
  measure: 'GPU process footprint (macOS footprint tool), MiB', nothingInjected: true, armsPlanned: ARMS, complete: arms.length === ARMS.length,
  fawnBuild, arms }, null, 1));
for (const name of ARMS) { log('arm', name); arms.push(await arm(name)); writeReport(); }
if (arms.some((a) => !a.repliesCompleted)) process.exitCode = 1;
for (const a of arms) console.log(a.name, JSON.stringify({ error: a.error, afterA: a.afterAMiB, peakB: a.peakDuringBLoadMiB, afterB: a.afterBMiB, before: a.nativeBeforeSharing,
  sharing: a.sharing, second: a.sharingSecondPass, afterSharing: a.afterSharingMiB, afterSession: a.afterSessionMiB, afterAClosed: a.afterAClosedMiB, events: a.events.length, refused: a.sharedWritesRefused, privateCopies: a.sharedWritesPrivateCopy, gpuErrors: a.gpuErrorLines.length }));
