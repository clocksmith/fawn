// Integration entrypoints: which files a JavaScript host runs, and how one is run.
import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const INTEGRATION_DIRECTORY = fileURLToPath(new URL('../integration/', import.meta.url));
const INTEGRATION_HOSTS = Object.freeze(['node', 'bun', 'deno']);
// Tests keep their shaders out of the user's folder, unless the caller names one.
const SHADER_CACHE = join(tmpdir(), 'doe-gpu-test-shaders');
const ENTRYPOINT_PATTERN = /^test-integration-.*\.js$/;

/** Files are named for the host they need; every other file is written for Node. */
function entrypointHost(fileName) {
  if (/-deno(?:[.-]|$)/.test(fileName)) return 'deno';
  if (/-bun(?:[.-]|$)/.test(fileName)) return 'bun';
  return 'node';
}

/** Entrypoint file names for any of `hosts`, in run order. */
async function discoverEntrypoints(hosts) {
  const entries = await readdir(INTEGRATION_DIRECTORY, { withFileTypes: true });
  return entries
    .filter(entry => entry.isFile() && ENTRYPOINT_PATTERN.test(entry.name) && hosts.includes(entrypointHost(entry.name)))
    .map(entry => entry.name)
    .sort();
}

/** The command that runs a file on a host, after `preload` when one is given. */
function hostInvocation(host, filePath, preload) {
  const preloading = preload ? ['--preload', preload] : [];
  if (host === 'bun') {
    return { command: typeof Bun !== 'undefined' ? process.execPath : 'bun', args: [...preloading, filePath] };
  }
  if (host === 'deno') {
    const command = typeof Deno !== 'undefined' ? Deno.execPath() : 'deno';
    return { command, args: ['run', '--allow-all', '--v8-flags=--expose-gc', ...preloading, filePath] };
  }
  return { command: typeof Bun === 'undefined' ? process.execPath : 'node',
    args: [...(preload ? ['--import', pathToFileURL(preload).href] : []), filePath] };
}

/** Run one entrypoint to completion. `code` is null when a signal or the timeout ended it. */
function runEntrypoint(host, fileName, { env = process.env, timeoutMs = 0, preload } = {}) {
  const { command, args } = hostInvocation(host, join(INTEGRATION_DIRECTORY, fileName), preload);
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: { DOE_SHADER_CACHE_DIR: SHADER_CACHE, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const result = { fileName, code: null, signal: null, timedOut: false, stdout: '', stderr: '' };
    const timer = timeoutMs > 0 ? setTimeout(() => {
      result.timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs) : null;
    child.stdout.setEncoding('utf8').on('data', (text) => { result.stdout += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { result.stderr += text; });
    child.on('error', (error) => { result.stderr += `${error.message}\n`; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ ...result, code, signal });
    });
  });
}

export { INTEGRATION_DIRECTORY, INTEGRATION_HOSTS, discoverEntrypoints, entrypointHost, runEntrypoint };
