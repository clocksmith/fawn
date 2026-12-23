// SPDX-License-Identifier: MIT
// Runs the pinned WebGPU conformance suite against the C runtime through the doe-gpu Node package.
// usage: node run.mjs <compiled CTS> <output folder> <query prefix>... [--workers N] [--slice N]
//        [--case-timeout ms] [--package <doe-gpu entry>] [--spec-list <file>]
// The compiled CTS is `tsc --project node.tsconfig.json --outDir <compiled CTS>` of the pinned
// checkout; run this from that checkout. The caller chooses the library (DOE_WEBGPU_LIB) and the
// Vulkan driver (VK_ICD_FILENAMES).
// A failure named in outdated.json is the suite's own: it stays in `fail`, and `outdated` counts it.
// outdated.json was judged against one revision of the suite, so no other revision runs.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    workers: { type: 'string', default: '6' },
    slice: { type: 'string', default: '400' },
    'case-timeout': { type: 'string', default: '60000' },
    package: { type: 'string', default: fileURLToPath(new URL('../../../../packages/doe-gpu/src/index.js', import.meta.url)) },
    'spec-list': { type: 'string' },
  },
});
const [compiledCts, outputFolder, ...prefixes] = positionals;
if (!compiledCts || !outputFolder || (prefixes.length === 0 && !values['spec-list'])) {
  throw new Error('Usage: run.mjs <compiled CTS> <output folder> <query prefix>... [options]');
}
const worker = fileURLToPath(new URL('worker.cjs', import.meta.url));
const caseTimeout = Number(values['case-timeout']);
const sliceSize = Number(values.slice);
const output = resolve(outputFolder);
mkdirSync(output, { recursive: true });

const suiteIsWrong = JSON.parse(readFileSync(new URL('outdated.json', import.meta.url), 'utf8'));
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (revision !== suiteIsWrong.suiteRevision) {
  throw new Error(`This checkout of the suite is at ${revision}; outdated.json was judged against ${suiteIsWrong.suiteRevision}`);
}

const RESTART_LIMIT = 200;
const STARTUP_TIMEOUT = 120_000;

function specFiles(folder) {
  return readdirSync(folder).sort().flatMap(name => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return specFiles(path);
    return name.endsWith('.spec.js') ? [path] : [];
  });
}

function readLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return {}; }
  });
}

function runWorker(args, resultPath) {
  return new Promise(done => {
    const child = spawn(process.execPath, ['--expose-gc', '--max-old-space-size=4096', worker, ...args],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let size = -1;
    let quietSince = Date.now();
    let timedOut = false;
    child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-2000); });
    const watch = setInterval(() => {
      const now = existsSync(resultPath) ? statSync(resultPath).size : 0;
      if (now !== size) { size = now; quietSince = Date.now(); }
      const limit = size > 0 ? caseTimeout : STARTUP_TIMEOUT;
      if (Date.now() - quietSince > limit) { timedOut = true; child.kill('SIGKILL'); }
    }, 500);
    child.on('close', (code, signal) => {
      clearInterval(watch);
      done({ code, signal, timedOut, stderr });
    });
  });
}

async function pool(items, count, action) {
  let next = 0;
  await Promise.all(Array.from({ length: count }, async () => {
    while (next < items.length) await action(items[next++]);
  }));
}

const root = join(resolve(compiledCts), 'webgpu');
const wanted = values['spec-list']
  ? new Set(readFileSync(values['spec-list'], 'utf8').split('\n').map(line => line.trim()).filter(Boolean)) : null;
const queries = specFiles(root)
  .map(path => 'webgpu:' + relative(root, path).slice(0, -'.spec.js'.length).split(sep).join(',') + ':*')
  .filter(query => (wanted ? wanted.has(query) : prefixes.some(prefix => query.startsWith(prefix))));

const fileName = query => query.slice('webgpu:'.length, -2).replaceAll(',', '-');
const workers = Number(values.workers);
const base = [resolve(compiledCts), resolve(values.package)];
const jobs = [];
await pool(queries, workers, async query => {
  const path = join(output, fileName(query) + '.list');
  if (!existsSync(path)) await runWorker([...base, path, query, '0', '1', '0', 'list'], path);
  // A file that could not be listed still gets one slice, which reports the error.
  const cases = readLines(path)[0]?.cases ?? 1;
  const slices = Math.ceil(cases / sliceSize);
  for (let slice = 0; slice < slices; slice++) jobs.push({ query, slice, slices });
});
jobs.sort((a, b) => a.query < b.query ? -1 : a.query > b.query ? 1 : a.slice - b.slice);

let finished = 0;
await pool(jobs, workers, async ({ query, slice, slices }) => {
  const path = join(output, `${fileName(query)}.${slice}of${slices}.jsonl`);
  if (!readLines(path).some(line => line.finished)) {
    writeFileSync(path, '');
    let skip = 0;
    for (let attempt = 0; attempt < RESTART_LIMIT; attempt++) {
      const result = await runWorker([...base, path, query, String(slice), String(slices), String(skip)], path);
      const lines = readLines(path);
      if (lines.at(-1)?.finished) break;
      const started = lines.findLast(line => line.start !== undefined);
      const lost = { status: result.timedOut ? 'timeout' : 'crash', signal: result.signal, log: result.stderr };
      if (!started || started.start < skip) {
        writeFileSync(path, JSON.stringify({ case: query, ...lost }) + '\n' + readFileSync(path, 'utf8') + '{"finished":true}\n');
        break;
      }
      if (lines.at(-1).start !== undefined) {
        writeFileSync(path, readFileSync(path, 'utf8') + JSON.stringify({ case: started.name, ...lost }) + '\n');
      }
      skip = started.start + 1;
    }
  }
  if (++finished % 50 === 0) process.stderr.write(`${finished}/${jobs.length} slices\n`);
});

const statuses = ['pass', 'warn', 'skip', 'fail', 'crash', 'timeout'];
const total = Object.fromEntries(statuses.map(status => [status, 0]));

// The conditions of outdated.json that decide whether a failure is still the suite's own.
const BYTES_PER_WORD = 4;
const conditions = {
  'storage-binding-below-largest-dispatch': ({ limits }) => limits.maxStorageBufferBindingSize <
    BYTES_PER_WORD * limits.maxComputeWorkgroupsPerDimension *
    Math.max(limits.maxComputeWorkgroupSizeX, limits.maxComputeWorkgroupSizeY, limits.maxComputeWorkgroupSizeZ),
  // An earlier case left the process changed, so the runtime is only cleared by a pass in a fresh one.
  'passes-alone': async line => {
    const path = join(output, 'alone.jsonl');
    writeFileSync(path, '');
    await runWorker([...base, path, line.case, '0', '1', '0'], path);
    return readLines(path).some(result => result.case === line.case && result.status === 'pass');
  },
};
const suiteErrors = new Map(suiteIsWrong.groups.flatMap(group => group.cases.map(name => [name, conditions[group.when]])));
async function isSuiteError(line) {
  if (line.status !== 'fail' || !suiteErrors.has(line.case)) return false;
  return await suiteErrors.get(line.case)?.(line) ?? true;
}
for (const { when } of suiteIsWrong.groups) {
  if (when !== undefined && !conditions[when]) throw new Error(`outdated.json has an unknown condition: ${when}`);
}
let outdated = 0;
const files = [];
for (const query of queries) {
  const counts = Object.fromEntries(statuses.map(status => [status, 0]));
  for (const name of readdirSync(output)) {
    if (!name.startsWith(fileName(query) + '.') || !name.endsWith('.jsonl')) continue;
    for (const line of readLines(join(output, name))) {
      if (line.status) { counts[line.status] += 1; total[line.status] += 1; }
      if (await isSuiteError(line)) outdated += 1;
    }
  }
  files.push({ query, ...counts });
}
writeFileSync(join(output, 'summary.json'), JSON.stringify({ total, outdated, files }, null, 1) + '\n');
console.log(JSON.stringify({ ...total, outdated }));
