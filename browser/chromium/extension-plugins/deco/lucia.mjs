// Starts and stops Lucia, the room's voice and wall, for Fawn's Movies switch. She runs from hatch/lucia, unchanged.
import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SERVER = process.env.LUCIA_SERVER || resolve(import.meta.dirname, '../../../../../hatch/lucia/server.mjs');
const PORT = Number(process.env.LUCIA_PORT || 8460);
const LOGS = process.env.DECO_LINK_LOGS || join(homedir(), '.local/share/deco/chrome-link');
const APP = process.env.LUCIA_APP; // Lucia.app, so macOS can ask about the microphone in her name.
const url = `http://127.0.0.1:${PORT}/`;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let starting = null;

// Only a program that is plainly Lucia's server, so nothing else on the port is ever stopped.
async function find() {
  const { stdout } = await run('lsof', ['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-t']).catch(() => ({ stdout: '' }));
  const pid = Number(stdout.trim().split('\n')[0]);
  if (!pid) return null;
  const { stdout: command } = await run('ps', ['-o', 'command=', '-p', String(pid)]).catch(() => ({ stdout: '' }));
  const { stdout: folder } = await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']).catch(() => ({ stdout: '' }));
  const hers = command.includes(SERVER) || (/\bserver\.mjs\b/.test(command) && folder.includes(`n${resolve(SERVER, '..')}\n`));
  if (!hers) throw new Error(`Something else is using port ${PORT}`);
  return pid;
}

async function start() {
  if (await find()) return { on: true, url };
  if (!existsSync(SERVER)) throw new Error('Lucia is not on this Mac');
  mkdirSync(LOGS, { recursive: true, mode: 0o700 });
  const file = join(LOGS, 'lucia.log');
  const log = openSync(file, 'w', 0o600);
  // On its own, so she stays when Chrome lets the helper go.
  const [command, args] = APP && existsSync(APP)
    ? ['open', ['-W', '-n', '-g', '-o', file, '--stderr', file, '--env', `PORT=${PORT}`, '--env', `PATH=${process.env.PATH}`, APP, '--args', process.execPath, SERVER, '--movie']]
    : [process.execPath, [SERVER, '--movie']];
  const child = spawn(command, args, { cwd: resolve(SERVER, '..'), env: { ...process.env, PORT: String(PORT) }, detached: true, stdio: ['ignore', log, log] });
  closeSync(log);
  let ended = false;
  child.on('error', () => (ended = true));
  child.on('exit', () => (ended = true));
  child.unref();
  // Long enough for the Mac to ask about the microphone the first time.
  for (let i = 0; i < 720; i++) {
    const said = readFileSync(file, 'utf8');
    if (ended) throw new Error(said.trim().split('\n').at(-1)?.slice(0, 160) || 'Lucia stopped');
    if (/^Listening\b/m.test(said)) return { on: true, url };
    await pause(250);
  }
  const pid = await find();
  process.kill(pid ?? child.pid, 'SIGTERM');
  throw new Error('Lucia did not start listening');
}

export async function lucia(what) {
  if (what === 'state') return { on: !starting && Boolean(await find()), url };
  if (what === 'on') return (starting ??= start().finally(() => (starting = null)));
  if (what !== 'off') throw new Error('Unknown request');
  const pid = await find();
  if (pid) process.kill(pid, 'SIGTERM'); // She closes her own models and microphone.
  for (let i = 0; pid && i < 40 && await find(); i++) await pause(150);
  return { on: false, url };
}
