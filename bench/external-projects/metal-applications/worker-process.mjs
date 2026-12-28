// A process that prints a result but cannot finish is a failed measurement.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';

const WORKER_TIMEOUT_MS = 10 * 60 * 1000;

function runWorker(application, provider, args, timeout = WORKER_TIMEOUT_MS) {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(DOE|DAWN|NODE)_/.test(name)));
  const started = new Date().toISOString();
  const { stdout, stderr, status, signal, error } = spawnSync(process.execPath, args, {
    encoding: 'utf8', env: environment, maxBuffer: 1 << 28, timeout, killSignal: 'SIGKILL',
  });
  const times = { started, finished: new Date().toISOString() };
  const line = stdout?.split('\n').findLast(candidate => candidate.startsWith('{"application"'));
  if (!error && status === 0 && line) return { ...times, ...JSON.parse(line) };
  const messages = stderr?.trim().split('\n');
  const reason = error?.code === 'ETIMEDOUT' ? `worker timed out after ${timeout} ms` :
    error?.message || messages?.find(candidate => /Error/.test(candidate)) || messages?.at(-1) || 'no result';
  return { ...times, application, provider, error: `status ${status}, signal ${signal}: ${reason.replaceAll(homedir(), '~').slice(0, 300)}` };
}

export { runWorker };
