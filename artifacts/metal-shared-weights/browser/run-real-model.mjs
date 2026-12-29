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
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserIdentities, launch, verifyStockProtocol } from './real-model-launch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === 'win32';
const SITES = { A: 'https://chat.webllm.ai/', B: 'https://ebenezerdon.github.io/simple-webllm-chat/' };
const PROMPTS = ['Say hi in three words.', 'Name two primary colors.', 'What is two plus two?', 'Name one planet.'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...parts) => console.error(new Date().toISOString().slice(11, 19), ...parts);

export const VALID_ARMS = ['stock-chrome', 'dawn', 'doe-sharing-off', 'doe-sharing-on', 'doe-upload-sharing'];

export function memorySamplerMetadata(platform = process.platform) {
  if (platform === 'win32') {
    return {
      memorySampler: 'windows_private_and_gpu_counters',
      measure: 'GPU process PrivateMemorySize64 and OS CommitTotal (Windows PowerShell Get-Process / GetPerformanceInfo), MiB',
    };
  }
  if (platform === 'darwin') {
    return {
      memorySampler: 'macos_footprint',
      measure: 'GPU process footprint (macOS footprint tool), MiB',
    };
  }
  throw new Error(`unsupported platform: ${platform}`);
}

// A receipt never records a missing or zero reading as a measurement.
export function requirePositiveMiB(value, what) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${what}: expected a positive MiB reading, received ${value}`);
  }
  return value;
}

export function resolvePlaywrightImportSpec(spec = process.env.PLAYWRIGHT || 'playwright', exists = fs.existsSync) {
  const chosen = spec || 'playwright';
  return exists(chosen) ? pathToFileURL(path.resolve(chosen)).href : chosen;
}

export function parseWin32MemoryLine(line) {
  if (typeof line !== 'string' || !line.startsWith('OK ')) return null;
  const parts = line.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const priv = Number(parts[1]);
  const ws = Number(parts[2]);
  const commitTotal = Number(parts[3]);
  const commitLimit = Number(parts[4]);
  if (![priv, ws, commitTotal, commitLimit].every((value) => Number.isFinite(value) && value > 0)) return null;
  return { mib: priv, workingSetMiB: ws, sysCommitMiB: commitTotal, sysCommitLimitMiB: commitLimit };
}

export function parseWin32TreeLine(line) {
  if (typeof line !== 'string' || !line.startsWith('TREE ')) return null;
  const parts = line.trim().split(/\s+/);
  if (parts.length !== 3) return null;
  const mib = Number(parts[1]);
  const processCount = Number(parts[2]);
  if (!Number.isFinite(mib) || mib <= 0 || !Number.isInteger(processCount) || processCount < 1) return null;
  return { mib, processCount };
}

export function parseWin32CommitLine(line) {
  if (typeof line !== 'string' || !line.startsWith('SYS ')) return null;
  const parts = line.trim().split(/\s+/);
  if (parts.length !== 3) return null;
  const total = Number(parts[1]);
  const limit = Number(parts[2]);
  return [total, limit].every((value) => Number.isFinite(value) && value > 0) ? total : null;
}

export function parseSharedUploadMetrics(stderr, listSha256 = null, traceUploads = false) {
  const refused = {};
  const copied = {};
  for (const line of stderr.split(/\r?\n/)) {
    const m = line.match(/doe_shared_buffer_(write_refused|private_copy): (path=\S+ size=\d+)/);
    if (m) {
      const tally = m[1] === 'private_copy' ? copied : refused;
      tally[m[2]] = (tally[m[2]] || 0) + 1;
    }
  }
  const sizes = (pattern) => [...stderr.matchAll(pattern)].map((m) => Number(m[1]));
  const first = sizes(/doe_shared_upload: first size=(\d+)/g);
  const joined = sizes(/doe_shared_upload: joined size=(\d+)/g);
  const joinedBytes = joined.reduce((sum, bytes) => sum + bytes, 0);
  const out = {
    runtimeAbiMismatchLogged: /runtime_abi_(mismatch|unverifiable)/.test(stderr),
    sharedUploads: {
      listSha256,
      joinedBytes,
      listed: Number((stderr.match(/doe_shared_upload: (\d+) hashes listed/) || [0, 0])[1]),
      first: first.length,
      joined: joined.length,
      joinedMiB: Math.round(joinedBytes / 1048576),
      listUnreadable: /doe_shared_upload: list not readable/.test(stderr),
    },
    sharedWritesRefused: refused,
    sharedWritesPrivateCopy: copied,
    memoryErrorLines: stderr.split(/\r?\n/).filter((line) => /out.of.memory|allocation failed|OOM-kill/i.test(line))
      .slice(0, 20).map((line) => line.slice(0, 300)),
    gpuErrorLines: [...new Set(stderr.split(/\r?\n/)
      .filter((line) => /validation|sealed|device.*lost|GPUValidationError/i.test(line))
      .map((line) => line.slice(0, 300)))].slice(0, 40),
  };
  if (traceUploads) {
    out.uploadTrace = {
      whole: [...stderr.matchAll(/doe_shared_upload_trace: whole sha256=(\w+) size=(\d+)/g)].map((m) => [m[1], Number(m[2])]),
      partial: [...stderr.matchAll(/doe_shared_upload_trace: partial (.*)/g)].map((m) => m[1]),
    };
  }
  return out;
}

export function validateConfig(env = process.env) {
  const arms = (env.ARMS || 'doe-sharing-off,dawn').split(',');
  for (const name of arms) {
    if (!VALID_ARMS.includes(name)) throw new Error(`unknown arm: ${name}`);
  }
  if (arms.includes('doe-upload-sharing') && !env.FAWN_UPLOAD_LIST) {
    throw new Error('doe-upload-sharing requires FAWN_UPLOAD_LIST for the selected public model');
  }
  const singleSite = env.SINGLE_SITE || '';
  if (singleSite && (!['A', 'B'].includes(singleSite) || arms.length !== 1 || arms[0] !== 'stock-chrome' || !env.CONCURRENT_PROMPT)) {
    throw new Error('SINGLE_SITE=A or B requires ARMS=stock-chrome and CONCURRENT_PROMPT');
  }
  const usesDoe = arms.some((name) => name.startsWith('doe-'));
  if (usesDoe && !env.FAWN_DOE_LIB) throw new Error('set FAWN_DOE_LIB for Doe arms');
  return {
    arms,
    usesDoe,
    singleSite: singleSite || null,
    fawnDoeLib: env.FAWN_DOE_LIB || null,
    scratch: env.SCRATCH || path.join(os.tmpdir(), 'shared-weights-real-model'),
    minBytes: Number(env.MIN_BYTES || 65536),
    temperature: env.SITE_A_TEMPERATURE === undefined ? null : Number(env.SITE_A_TEMPERATURE),
    first: env.FIRST === 'B' ? 'B' : 'A',
    model: env.MODEL || 'SmolLM2-360M-Instruct-q4f32_1-MLC',
    concurrentPrompt: env.CONCURRENT_PROMPT || null,
    loadTimeoutMs: Number(env.LOAD_TIMEOUT_S || 900) * 1000,
  };
}

// Persistent Windows sampler avoids spawning PowerShell on each memory sample.
// Supports GPU <browserPid>, MEM <pid>, TREE <browserPid>, and SYS.
// spawnProcess is replaceable so tests can hold the child and break its pipes.
export function createWin32Sampler({ spawnProcess = spawn } = {}) {
  const psScript = [
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Globalization;',
    'using System.Runtime.InteropServices;',
    'public static class FawnWinRealMem {',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct PERF_INFO {',
    '    public uint cb; public UIntPtr CommitTotal; public UIntPtr CommitLimit; public UIntPtr CommitPeak;',
    '    public UIntPtr PhysicalTotal; public UIntPtr PhysicalAvailable; public UIntPtr SystemCache;',
    '    public UIntPtr KernelTotal; public UIntPtr KernelPaged; public UIntPtr KernelNonpaged;',
    '    public UIntPtr PageSize; public uint HandleCount; public uint ProcessCount; public uint ThreadCount;',
    '  }',
    '  [DllImport("psapi.dll", SetLastError = true)]',
    '  public static extern bool GetPerformanceInfo(out PERF_INFO info, uint size);',
    '  public static string CommitPair() {',
    '    PERF_INFO pi; pi.cb = (uint)Marshal.SizeOf(typeof(PERF_INFO));',
    '    if (!GetPerformanceInfo(out pi, pi.cb)) return "-1 -1";',
    '    double page = (double)pi.PageSize.ToUInt64() / 1048576.0;',
    '    double total = Math.Round((double)pi.CommitTotal.ToUInt64() * page, 2);',
    '    double limit = Math.Round((double)pi.CommitLimit.ToUInt64() * page, 2);',
    '    return total.ToString(CultureInfo.InvariantCulture) + " " + limit.ToString(CultureInfo.InvariantCulture);',
    '  }',
    '}',
    '"@',
    '$inv = [System.Globalization.CultureInfo]::InvariantCulture',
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
    '      $priv = [math]::Round($pr.PrivateMemorySize64 / 1048576.0, 2).ToString($inv)',
    '      $ws = [math]::Round($pr.WorkingSet64 / 1048576.0, 2).ToString($inv)',
    '      $sys = [FawnWinRealMem]::CommitPair()',
    '      [Console]::Out.WriteLine("OK $priv $ws $sys")',
    '    } catch { [Console]::Out.WriteLine("DEAD") }',
    '  } elseif ($parts[0] -eq "TREE") {',
    '    $root = [int]$parts[1]',
    '    $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId -ErrorAction SilentlyContinue',
    '    $byParent = @{}',
    '    $rootLive = $false',
    '    foreach ($row in $all) {',
    '      if ([int]$row.ProcessId -eq $root) { $rootLive = $true }',
    '      $pp = [int]$row.ParentProcessId',
    '      if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = New-Object System.Collections.Generic.List[int] }',
    '      $byParent[$pp].Add([int]$row.ProcessId)',
    '    }',
    '    $seen = New-Object System.Collections.Generic.HashSet[int]',
    '    $q = New-Object System.Collections.Generic.Queue[int]',
    '    if ($seen.Add($root)) { $q.Enqueue($root) }',
    '    while ($q.Count -gt 0) {',
    '      $cur = $q.Dequeue()',
    '      if ($byParent.ContainsKey($cur)) {',
    '        foreach ($childPid in $byParent[$cur]) {',
    '          if ($seen.Add($childPid)) { $q.Enqueue($childPid) }',
    '        }',
    '      }',
    '    }',
    '    [double]$sumBytes = 0',
    '    $count = 0',
    '    foreach ($id in $seen) {',
    '      try {',
    '        $pr = [System.Diagnostics.Process]::GetProcessById($id)',
    '        $pr.Refresh()',
    '        $sumBytes += [double]$pr.PrivateMemorySize64',
    '        $count++',
    '      } catch { if ($id -eq $root) { $rootLive = $false } }',
    '    }',
    '    $sumMiB = [math]::Round($sumBytes / 1048576.0, 2).ToString($inv)',
    // Windows keeps an exited parent's PID on its children, so orphans alone are not the browser's tree.
    // A failed process query lists no root either.
    '    if ($rootLive) { [Console]::Out.WriteLine("TREE $sumMiB $count") } else { [Console]::Out.WriteLine("DEAD") }',
    '  } elseif ($parts[0] -eq "SYS") {',
    '    [Console]::Out.WriteLine("SYS " + [FawnWinRealMem]::CommitPair())',
    '  }',
    '  [Console]::Out.Flush()',
    '}',
  ].join('\n');
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const child = spawnProcess('powershell.exe', ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', encoded], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let buffer = '';
  let closedError = null;
  const waiters = [];
  const failWaiters = (err) => {
    closedError = closedError || err;
    while (waiters.length) waiters.shift().reject(closedError);
  };
  const failStream = (name) => (err) => failWaiters(new Error(`win32 sampler ${name}: ${err.message}`, { cause: err }));
  // These stay attached for the child's life: an unhandled stream error would end Node mid-run.
  child.on('error', failStream('process'));
  child.stdin.on('error', failStream('stdin'));
  child.stdout.on('error', failStream('stdout'));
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
      child.stdin.write(`${cmd}\n`); // A failed write reaches the stdin error listener.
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
      return parseWin32MemoryLine(out);
    },
    async tree(browserPid) {
      const out = await ask(`TREE ${browserPid}`);
      return parseWin32TreeLine(out);
    },
    async sysCommitMiB() {
      return parseWin32CommitLine(await ask('SYS'));
    },
    close() {
      failWaiters(new Error('win32 sampler closed'));
      if (child.stdin.writable && !child.stdin.destroyed) child.stdin.end('QUIT\n');
      try { child.kill('SIGTERM'); } catch {}
    },
  };
}

export async function win32TreeMiB(sampler, browserPid) {
  const sample = await sampler.tree(browserPid);
  return requirePositiveMiB(sample ? Math.round(sample.mib) : null, `Windows process tree of browser ${browserPid}`);
}

export async function win32ProcessMiB(sampler, pid) {
  const sample = await sampler.sample(pid);
  return requirePositiveMiB(sample ? Math.round(sample.mib) : null, `Windows process ${pid}`);
}

export async function win32CommitMiB(sampler) {
  return requirePositiveMiB(await sampler.sysCommitMiB(), 'Windows system commit');
}

let winSampler = null;

function macFootprintMiB(pid) {
  // Bytes, because the default output rounds anything over a gigabyte to a whole number of GB.
  const match = execFileSync('footprint', ['-f', 'bytes', String(pid)], { encoding: 'utf8' }).match(/Footprint:\s+(\d+)\s+B\b/);
  if (!match) throw new Error('footprint output not understood');
  return requirePositiveMiB(Math.round(Number(match[1]) / 1048576), `footprint of process ${pid}`);
}

async function gpuProcess(browserPid) {
  if (IS_WIN) return winSampler.gpuProcess(browserPid);
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
  const row = rows.find((line) => line.trim().split(/\s+/)[1] === String(browserPid) && line.includes('--type=gpu-process'));
  return row ? Number(row.trim().split(/\s+/)[0]) : null;
}

// Every process of one browser: the browser itself and its descendants (GPU, renderers, utilities).
async function browserTreeMiB(browserPid) {
  if (IS_WIN) return win32TreeMiB(winSampler, browserPid);
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const pids = [browserPid, ...rows.filter((row) => row[1] === browserPid).map((row) => row[0])];
  let total = 0;
  for (const pid of pids) { try { total += macFootprintMiB(pid); } catch { /* the process ended between ps and footprint */ } }
  return requirePositiveMiB(Math.round(total), `process tree of browser ${browserPid}`);
}

async function processMemoryMiB(pid) {
  if (IS_WIN) return win32ProcessMiB(winSampler, pid);
  return macFootprintMiB(pid);
}

async function settled(pid) {
  const readings = [await processMemoryMiB(pid)];
  const maxTries = IS_WIN ? 20 : 40;
  const intervalMs = IS_WIN ? 400 : 700;
  for (let tries = 0; tries < maxTries; tries++) {
    await sleep(intervalMs);
    readings.push(await processMemoryMiB(pid));
    const last = readings.slice(-3);
    if (last.length === 3 && Math.max(...last) - Math.min(...last) < 3) return last[2];
  }
  return readings.at(-1);
}

function makeSites(config) {
  const siteA = {
    assistantText(page, prompt) {
      // The chat store retains the assistant's raw Markdown as each chunk arrives.
      return page.evaluate((p) => {
        const state = JSON.parse(localStorage.getItem('chat-next-web-store'))?.state;
        const messages = state?.sessions?.[state.currentSessionIndex]?.messages;
        if (!Array.isArray(messages)) throw new Error('site A: missing chat session');
        const user = messages.at(-2);
        const answer = messages.at(-1);
        if (user?.role !== 'user' || user.content !== p || answer?.role !== 'assistant') return '';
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
      await page.evaluate(([model, temperature]) => {
        const c = JSON.parse(localStorage.getItem('app-config'));
        c.state.modelConfig.model = model;
        if (temperature !== null) c.state.modelConfig.temperature = temperature;
        localStorage.setItem('app-config', JSON.stringify(c));
      }, [config.model, config.temperature]);
      await page.reload({ waitUntil: 'load' });
      await page.waitForTimeout(6000);
      if (!await page.evaluate((model) => document.body.innerText.includes(model), config.model)) throw new Error('site A does not show the model');
    },
    async ask(page, prompt, captureAnswer) { // The site loads the model on the first prompt.
      const replies = () => page.evaluate(() => (document.body.innerText.match(/Decode:/g) || []).length);
      const failures = () => page.evaluate(() => (document.body.innerText.match(/Empty response generated by LLM/g) || []).length);
      const [before, failedBefore] = await Promise.all([replies(), failures()]);
      const box = page.locator('textarea').first();
      await box.click();
      await box.fill(prompt);
      if (await box.inputValue() !== prompt) throw new Error('site A: input differs from requested prompt');
      await page.keyboard.press('Enter');
      const start = Date.now();
      for (;;) { // A reply ends with its "Decode:" speed line; the site reports a failed one as an empty response.
        await sleep(1000);
        if (await replies() > before) break;
        if (await failures() > failedBefore) throw new Error('site A: Empty response generated by LLM');
        if (Date.now() - start > config.loadTimeoutMs) throw new Error(`site A: no reply in ${config.loadTimeoutMs / 1000} s`);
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
      return page.locator('#output').evaluate((output, p) => {
        if (output.querySelector('.error')) throw new Error('site B: reply failed');
        const prefix = `You: ${p}\n\nAssistant: `;
        return output.textContent.startsWith(prefix) ? output.textContent.slice(prefix.length) : '';
      }, prompt);
    },
    async load(page) {
      await page.goto(SITES.B, { waitUntil: 'load', timeout: 120000 });
      await page.selectOption('#model-select', config.model);
      await page.click('#load-model');
      await page.waitForFunction(() => /Model ready/.test(document.getElementById('output').textContent),
        null, { timeout: config.loadTimeoutMs, polling: 1000 });
    },
    async ask(page, prompt, captureAnswer) {
      const box = page.locator('#prompt');
      await box.fill(prompt);
      if (await box.inputValue() !== prompt) throw new Error('site B: input differs from requested prompt');
      await page.click('button[type="submit"]');
      // The site enables Send only after the stream finishes or its error handler runs.
      await page.waitForFunction(() => !document.querySelector('#chat-form button[type="submit"]').disabled,
        null, { timeout: config.loadTimeoutMs });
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
  return { A: siteA, B: siteB };
}

function headlessArgs(env = process.env) {
  if (env.FAWN_HEADLESS === '0') return [];
  if (env.FAWN_HEADLESS === 'classic') return ['--headless'];
  return ['--headless=new'];
}

async function runArm(name, config, identities, chromium, sites) {
  const stock = name === 'stock-chrome'; // An unmodified Chrome (CHROME_BINARY) with its own flags only.
  const identity = stock ? identities.stock : identities.fawn;
  const runtime = stock ? 'stock' : name === 'dawn' ? 'dawn' : 'doe';
  const uploadSharing = name === 'doe-upload-sharing'; // Doe shares listed uploads as they arrive; no call from the browser side.
  const share = name === 'doe-sharing-on';
  const profile = path.join(config.scratch, `profile-${name}${config.singleSite ? `-site-${config.singleSite}` : ''}`);
  fs.mkdirSync(profile, { recursive: true });
  const childEnv = { ...process.env };
  const uploadList = uploadSharing ? fs.realpathSync(process.env.FAWN_UPLOAD_LIST) : null;
  const listSha256 = uploadList ? crypto.createHash('sha256').update(fs.readFileSync(uploadList)).digest('hex') : null;
  delete childEnv.DOE_SHARED_UPLOAD_LIST;
  delete childEnv.DOE_SHARED_UPLOAD_TRACE;
  const traceUploads = runtime === 'doe' && process.env.FAWN_TRACE_UPLOADS === '1';
  if (traceUploads) childEnv.DOE_SHARED_UPLOAD_TRACE = '1';
  if (uploadList) childEnv.DOE_SHARED_UPLOAD_LIST = uploadList;
  const processHandle = launch(identity.binary, [
    ...headlessArgs(),
    ...(stock ? [] : [`--use-webgpu-runtime=${runtime}`]),
    ...(runtime === 'doe' ? [`--doe-webgpu-library-path=${config.fawnDoeLib}`] : []),
    '--enable-logging=stderr', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', 'about:blank',
  ], childEnv);
  const { child } = processHandle;
  let browser;
  let stage = 'browser launch';
  const result = {
    name, runtime, share, browser: null, minBytes: config.minBytes, events: [], outputs: {},
    firstSite: config.singleSite || config.first, executable: identity, siteATemperature: config.temperature,
  };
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
        const reply = await cdp.send('Browser.fawnShareIdenticalBuffers', { minBytes: config.minBytes, share: doShare })
          .catch((e) => ({ ok: false, message: String(e).slice(0, 200) }));
        if (reply.ok || !doShare || tries >= 4) return reply;
        await sleep(1000);
      }
    };
    const one = result.firstSite;
    const two = one === 'A' ? 'B' : 'A'; // The memory fields named A and B below mean the first and second site loaded.
    const pages = {};
    // The browser with no site open, so the totals below include what it allocates for itself.
    await sleep(3000);
    result.zeroTabsBrowserMiB = await browserTreeMiB(child.pid);
    const gpuAtStart = await gpuProcess(child.pid);
    if (gpuAtStart) result.zeroTabsGpuMiB = await processMemoryMiB(gpuAtStart);
    stage = `first site ${one} load and reply`;
    pages[one] = await context.newPage();
    watch(one, pages[one]);
    await sites[one].load(pages[one]);
    if (config.singleSite) {
      result.outputs[`${one}1`] = await sites[one].ask(pages[one], PROMPTS[0]);
      stage = `single site ${one} scored reply`;
      let assistantReply;
      await sites[one].ask(pages[one], config.concurrentPrompt, (text) => { assistantReply = text; });
      if (!assistantReply?.trim()) throw new Error(`site ${one}: missing full assistant reply`);
      result.singleSite = { site: one, prompt: config.concurrentPrompt, assistantReply };
      return;
    }
    let gpu = await gpuProcess(child.pid);
    if (gpu) result.beforeModelsMiB = await settled(gpu);
    result.outputs[`${one}1`] = await sites[one].ask(pages[one], PROMPTS[0]);
    for (let tries = 0; tries < 20 && !gpu; tries++) {
      gpu = await gpuProcess(child.pid);
      if (!gpu) await sleep(150);
    }
    if (!gpu) throw new Error('GPU process not found');
    log(name, one, 'answered');
    result.afterAMiB = await settled(gpu);
    result.afterABrowserMiB = await browserTreeMiB(child.pid);
    result.nativeAfterA = await ask(false);

    stage = `second site ${two} load and reply`;
    pages[two] = await context.newPage();
    watch(two, pages[two]);
    let peak = 0;
    let browserPeak = 0;
    let sampling = true;
    const sampler = (async () => { while (sampling) { peak = Math.max(peak, await processMemoryMiB(gpu)); await sleep(50); } })();
    const browserSampler = (async () => { while (sampling) { browserPeak = Math.max(browserPeak, await browserTreeMiB(child.pid)); await sleep(250); } })();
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
    result.afterBBrowserMiB = await browserTreeMiB(child.pid);
    result.nativeBeforeSharing = await ask(false);

    if (share) {
      result.sharing = await ask(true);
      // A second pass picks up pairs skipped while a device was busy.
      result.sharingSecondPass = await ask(true);
      result.afterSharingMiB = await settled(gpu);
      result.nativeAfterSharing = await ask(false);
      log(name, 'sharing', JSON.stringify(result.sharing), 'footprint', result.afterBMiB, '->', result.afterSharingMiB);
    }
    if (config.concurrentPrompt) {
      stage = 'concurrent replies';
      let both = 0;
      let bothGpu = 0;
      let on = true;
      const started = Date.now();
      const memorySamples = [];
      async function during() {
        while (on) {
          const startMs = Date.now() - started;
          const browserMiB = await browserTreeMiB(child.pid);
          const gpuMiB = await processMemoryMiB(gpu);
          memorySamples.push({ startMs, endMs: Date.now() - started, browserMiB, gpuMiB });
          both = Math.max(both, browserMiB);
          bothGpu = Math.max(bothGpu, gpuMiB);
          await sleep(250);
        }
      }
      const timeline = [];
      async function sampleGrowth() {
        const [a, b] = await Promise.all(['A', 'B'].map((site) => sites[site].assistantText(pages[site], config.concurrentPrompt)));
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
          const reply = await sites[k].ask(pages[k], config.concurrentPrompt, (answer) => { assistantReplies[k] = answer; })
            .catch((e) => `ERROR ${String(e).slice(0, 200)}`);
          spans[k] = Date.now() - started;
          return reply;
        }));
      } finally {
        on = false;
        for (const sample of await concurrentSamples) if (sample.status === 'rejected') throw sample.reason;
      }
      await sampleGrowth();
      let grewA = 0;
      let grewB = 0;
      let grewBoth = 0;
      for (let i = 1; i < timeline.length; i++) {
        const a = timeline[i][1] > timeline[i - 1][1];
        const b = timeline[i][2] > timeline[i - 1][2];
        grewA += a;
        grewB += b;
        grewBoth += a && b;
      }
      const platformMemoryAfter = IS_WIN
        ? { swapUsedMiBAfter: null, sysCommitMiBAfter: await win32CommitMiB(winSampler) }
        : { swapUsedMiBAfter: Number((execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' }).match(/used = ([\d.]+)M/) || [0, 0])[1]) };
      result.concurrent = {
        growthSource: 'current-prompt-assistant-text-utf16/v1',
        intervals: timeline.length - 1,
        intervalsAGrew: grewA,
        intervalsBGrew: grewB,
        intervalsBothGrew: grewBoth,
        timeline: timeline.map(([t, a, b]) => [t - timeline[0][0], a, b]),
        timelineStartMs: timeline[0][0] - started,
        memorySamples,
        prompt: config.concurrentPrompt,
        assistantReplies,
        replies: { [one]: replies[0], [two]: replies[1] },
        msToReply: spans,
        browserPeakMiB: both,
        gpuPeakMiB: bothGpu,
        ...platformMemoryAfter,
      };
      log(name, 'concurrent', JSON.stringify(spans), 'browser peak', both);
    }
    // A longer session after sharing: both sites keep answering.
    stage = 'follow-up replies';
    for (let i = 1; i < PROMPTS.length; i++) {
      for (const k of [one, two]) {
        result.outputs[`${k}${i + 1}`] = await sites[k].ask(pages[k], PROMPTS[i]).catch((e) => `ERROR ${String(e).slice(0, 200)}`);
      }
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
    result.siteAReplies = Object.keys(result.outputs).filter((k) => k[0] === 'A').sort()
      .map((k) => (result.outputs[k].match(/Copy \| (.*?) \| Prefill:/) || [null, result.outputs[k]])[1]);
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
  Object.assign(result, parseSharedUploadMetrics(stderr, listSha256, traceUploads));
  const replies = [...Object.values(result.outputs), ...Object.values(result.concurrent?.replies || {})];
  result.repliesCompleted = !result.error && replies.every((reply) => !reply.startsWith('ERROR '));
  return result;
}

async function main() {
  const config = validateConfig(process.env);
  const identities = browserIdentities(config.arms, process.env);
  const { chromium } = await import(resolvePlaywrightImportSpec(process.env.PLAYWRIGHT));
  const sites = makeSites(config);
  const arms = [];
  const out = process.argv[2] || path.join(here, 'real-model-receipt.json');
  const fawnBuild = identities.fawn && {
    ...JSON.parse(process.env.FAWN_BUILD_JSON || '{}'),
    ...identities.fawn,
    ...(config.usesDoe && {
      doeLibrary: config.fawnDoeLib,
      doeLibrarySha256: crypto.createHash('sha256').update(fs.readFileSync(config.fawnDoeLib)).digest('hex'),
    }),
  };
  const { memorySampler, measure } = memorySamplerMetadata();
  // The receipt is rewritten after every arm, so a run that is cut short keeps the arms it finished.
  // armsPlanned lists what was asked for; a receipt with fewer arms than that is an incomplete run.
  const writeReport = () => fs.writeFileSync(out, JSON.stringify({
    schema: 'fawn.shared-weights-real-model/v1',
    timestamp: new Date().toISOString(),
    model: config.model,
    sites: config.singleSite ? { [config.singleSite]: SITES[config.singleSite] } : SITES,
    ...(config.singleSite && { singleSite: config.singleSite }),
    prompts: config.singleSite ? [PROMPTS[0]] : PROMPTS,
    concurrentPrompt: config.concurrentPrompt,
    memorySampler,
    measure,
    nothingInjected: true,
    armsPlanned: config.arms,
    complete: arms.length === config.arms.length,
    fawnBuild,
    arms,
  }, null, 1));
  if (IS_WIN) winSampler = createWin32Sampler();
  try {
    for (const name of config.arms) {
      log('arm', name);
      arms.push(await runArm(name, config, identities, chromium, sites));
      writeReport();
    }
  } finally {
    winSampler?.close();
    winSampler = null;
  }
  if (arms.some((a) => !a.repliesCompleted)) process.exitCode = 1;
  for (const a of arms) {
    console.log(a.name, JSON.stringify({
      error: a.error,
      afterA: a.afterAMiB,
      peakB: a.peakDuringBLoadMiB,
      afterB: a.afterBMiB,
      before: a.nativeBeforeSharing,
      sharing: a.sharing,
      second: a.sharingSecondPass,
      afterSharing: a.afterSharingMiB,
      afterSession: a.afterSessionMiB,
      afterAClosed: a.afterAClosedMiB,
      events: a.events.length,
      refused: a.sharedWritesRefused,
      privateCopies: a.sharedWritesPrivateCopy,
      gpuErrors: a.gpuErrorLines.length,
    }));
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  await main();
}
