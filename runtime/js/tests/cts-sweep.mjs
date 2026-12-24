// A fresh process owns each upstream suite. Keep a bounded output tail even for very large suites.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, readSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TAIL_BYTES = 8192;
const FAILED_CASE = /^\[fail\] (\S+) \(/gm;
const EMPTY_SUITE = 'does not match any cases';
const STDERR_CHARACTERS = 1024;
const LIMITS = Object.freeze([
  'maxStorageBufferBindingSize', 'maxComputeWorkgroupsPerDimension', 'maxComputeWorkgroupSizeX',
  'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ',
]); // what cts-expectations.js looks at

const terminalCounts = [
  ['passed', /Passed\s+w\/o warnings\s*=\s*(\d+)\s*\/\s*(\d+)/],
  ['warnings', /Passed with warnings\s*=\s*(\d+)\s*\/\s*(\d+)/],
  ['skips', /Skipped\s*=\s*(\d+)\s*\/\s*(\d+)/],
  ['failures', /Failed\s*=\s*(\d+)\s*\/\s*(\d+)/],
];

export function identifySweepHost(host, backend, adapterType) {
  const provider = new URL('../provider.js', import.meta.url).href;
  const script = `
    import { createGPU, resolveHost } from ${JSON.stringify(provider)};
    const options = ${JSON.stringify({ backend, adapterType })};
    const { info, limits } = await createGPU(options).requestAdapter();
    console.log(JSON.stringify({ provider: 'doe-js', platform: process.platform, arch: process.arch,
      version: process.versions.bun ?? process.version, libraryPath: resolveHost(options).libraryPath,
      adapter: { backend: options.backend, description: info.description, isFallbackAdapter: info.isFallbackAdapter },
      limits: Object.fromEntries(${JSON.stringify(LIMITS)}.map(name => [name, limits[name]])) }));
    process.exit();
  `;
  const result = spawnSync(host, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000 });
  if (result.status !== 0) throw new Error(`${backend} host identity probe failed: ` + (result.stderr || result.error));
  const { libraryPath, ...identity } = JSON.parse(result.stdout);
  if (identity.adapter.isFallbackAdapter !== (adapterType === 'software')) {
    throw new Error('CTS adapter type differs from requested type');
  }
  identity.abiSha256 = createHash('sha256').update(readFileSync(libraryPath)).digest('hex');
  return identity;
}

function readTail(file) {
  const { size } = fstatSync(file), bytes = Buffer.alloc(Math.min(size, TAIL_BYTES));
  readSync(file, bytes, 0, bytes.length, size - bytes.length);
  return bytes.toString('utf8');
}

// The runner exits right after printing its summary. Node drops what a pipe has not taken by then, which lost the
// summary of every suite with a long failure report. Writes to a file are complete when they return.
function runSuite(host, args, cwd, query, timeout, path) {
  return new Promise(settle => {
    const output = openSync(path, 'w+');
    const child = spawn(host, [...args, query], { cwd, stdio: ['ignore', output, 'pipe'] });
    let stderr = '';
    let timedOut = false;
    let isSettled = false; // a failed launch can report both an error and a close
    const resolve = result => {
      if (isSettled) return;
      isSettled = true;
      closeSync(output);
      unlinkSync(path);
      settle(result);
    };
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-STDERR_CHARACTERS); });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ query, status: 'launch-error', error: error.message });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) return resolve({ query, status: 'timeout' });
      if (signal) return resolve({ query, status: 'signal', signal });
      const tail = readTail(output);
      const marker = '** Summary **';
      const position = tail.lastIndexOf(marker);
      if (position < 0) {
        // Some suite files hold only plans.
        if (tail.includes(EMPTY_SUITE)) return resolve({ query, status: 'empty' });
        return resolve({ query, status: 'no-summary', code, stderr });
      }
      const summary = tail.slice(position + marker.length);
      const counts = {};
      let total;
      for (const [key, pattern] of terminalCounts) {
        const match = pattern.exec(summary);
        if (!match || (total !== undefined && total !== Number(match[2]))) {
          return resolve({ query, status: 'no-summary', code, stderr });
        }
        counts[key] = Number(match[1]);
        total = Number(match[2]);
      }
      if (!total || Object.values(counts).reduce((a, b) => a + b, 0) !== total) {
        return resolve({ query, status: 'invalid-summary', code });
      }
      const status = code === 0 && counts.passed === total ? 'passed' : 'incomplete';
      if (counts.failures === 0) return resolve({ query, status, code, ...counts });
      const failed = new Set(Array.from(readFileSync(path, 'latin1').matchAll(FAILED_CASE), ([, name]) => name));
      resolve({ query, status, code, ...counts, failed: [...failed] });
    });
  });
}

export async function runSweep(queries, host, args, cwd, { workers, timeout }) {
  const results = new Array(queries.length);
  let next = 0;
  let done = 0;
  const directory = mkdtempSync(join(tmpdir(), 'doe-cts-'));
  async function worker() {
    while (next < queries.length) {
      const index = next++;
      results[index] = await runSuite(host, args, cwd, queries[index], timeout, join(directory, `${index}.txt`));
      if (++done % 50 === 0) process.stderr.write(`${done}/${queries.length} suite files\n`);
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  rmdirSync(directory);
  return results;
}
