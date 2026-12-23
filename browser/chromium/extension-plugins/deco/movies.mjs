// Starts and stops Fawn's movie picker, a server on this Mac that listens, talks and feeds its page.
import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SERVER = process.env.FAWN_MOVIES || resolve(import.meta.dirname, '../../../../../hatch/fawn/server.mjs');
const PORT = Number(process.env.FAWN_MOVIES_PORT || 8460);
const LOGS = process.env.DECO_LINK_LOGS || join(homedir(), '.local/share/deco/chrome-link');
const url = `http://127.0.0.1:${PORT}/`;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let starting = null;

// Only a program that is plainly that server, so nothing else on the port is ever stopped.
async function find() {
  const { stdout } = await run('lsof', ['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-t']).catch(() => ({ stdout: '' }));
  const pid = Number(stdout.trim().split('\n')[0]);
  if (!pid) return null;
  const { stdout: command } = await run('ps', ['-o', 'command=', '-p', String(pid)]).catch(() => ({ stdout: '' }));
  const { stdout: folder } = await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']).catch(() => ({ stdout: '' }));
  const ours = command.includes(SERVER) || (/\bserver\.mjs\b/.test(command) && folder.includes(`n${resolve(SERVER, '..')}\n`));
  if (!ours) throw new Error(`Something else is using port ${PORT}`);
  return pid;
}

async function start() {
  if (await find()) return { on: true, url };
  if (!existsSync(SERVER)) throw new Error('Dinner and a show is not on this Mac');
  mkdirSync(LOGS, { recursive: true, mode: 0o700 });
  const file = join(LOGS, 'movies.log');
  const log = openSync(file, 'w', 0o600);
  // On its own, so it stays when Chrome lets the helper go.
  // --page: the page is the microphone and speaker, so Chrome asks, and closing the tab stops the listening.
  const child = spawn(process.execPath, [SERVER, '--page', '--movie'], { cwd: resolve(SERVER, '..'), env: { ...process.env, PORT: String(PORT) }, detached: true, stdio: ['ignore', log, log] });
  closeSync(log);
  let ended = false;
  child.on('error', () => (ended = true));
  child.on('exit', () => (ended = true));
  child.unref();
  for (let i = 0; i < 240; i++) {
    const said = readFileSync(file, 'utf8');
    if (ended) throw new Error(said.trim().split('\n').at(-1)?.slice(0, 160) || 'Dinner and a show stopped');
    if (/^Listening\b/m.test(said)) return { on: true, url };
    await pause(250);
  }
  const pid = await find();
  process.kill(pid ?? child.pid, 'SIGTERM');
  throw new Error('Dinner and a show did not start listening');
}

export async function movies(what) {
  if (what === 'state') return { on: !starting && Boolean(await find()), url };
  if (what === 'on') return (starting ??= start().finally(() => (starting = null)));
  if (what !== 'off') throw new Error('Unknown request');
  const pid = await find();
  if (pid) process.kill(pid, 'SIGTERM'); // It closes its own models.
  for (let i = 0; pid && i < 40 && await find(); i++) await pause(150);
  return { on: false, url };
}
