// Local tools for the standalone room agent.
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const DECO = process.env.DECO_ROOT || resolve(import.meta.dirname, '../../../../..');
const LOGS = process.env.DECO_LINK_LOGS || join(homedir(), '.local/share/deco/chrome-link');
const READS = {
  mesh_session: ['whoami', 'peers'],
  mesh_mail: ['wait', 'last_get', 'last_list', 'decision_status'],
  mesh_lane: ['list'],
  mesh_work: ['list', 'status'],
  mesh_lease: ['list', 'status', 'slots'],
};
const GITHUB = /^\/?(user|users|repos|orgs|search|gists|notifications|issues)(\/[\w.@%+~:\/-]*)?(\?[^\s#]*)?$/;
const github = {
  name: 'github_read',
  description: 'Reads anything in my GitHub account, private repositories included. "path" is a GitHub REST path, such as user/repos?per_page=100&sort=pushed, repos/OWNER/REPO/commits, or repos/OWNER/REPO/contents/FILE. Set "raw" for a file’s text. It cannot change anything.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, raw: { type: 'boolean' } }, required: ['path'], additionalProperties: false },
};

// "read" runs at once, "change" needs a click, "always" needs a click every time.
export function needs(tool, input = {}) {
  if (tool === 'github_read' || tool === 'mesh_inspect') return 'read';
  if (tool === 'mesh_approve' || tool === 'mesh_host') return 'always';
  if (tool === 'mesh_mail' && input.op === 'inbox') return input.mailbox && input.peek !== true ? 'change' : 'read';
  return READS[tool]?.includes(input.op) ? 'read' : 'change';
}

export async function readGithub({ path, raw } = {}, exec = run) {
  if (typeof path !== 'string' || !GITHUB.test(path) || path.split('?')[0].split('/').some((part) => /^(\.|%2e){1,2}$/i.test(part))) throw new Error('That is not a GitHub path I can read');
  const { stdout } = await exec('gh', ['api', '--method', 'GET', '--hostname', 'github.com', '-H', `Accept: application/vnd.github${raw ? '.raw' : ''}+json`, path], { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 });
  try { return JSON.parse(stdout); } catch { return stdout; }
}

export function createLink({ mesh, exec, log = () => {} }) {
  const names = new Set([...mesh.tools.map(({ name }) => name), github.name]);
  return async ({ op, tool, input = {}, approved }) => {
    if (op === 'tools') return [...mesh.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), github];
    if (!names.has(tool)) throw new Error(`There is no tool called ${tool}`);
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('"input" must be an object');
    const kind = needs(tool, input);
    if (op === 'needs') return kind;
    if (op !== 'call') throw new Error('Unknown request');
    if (kind !== 'read' && approved !== true) throw new Error('That needs the person’s approval');
    try {
      const value = tool === github.name ? await readGithub(input, exec) : await mesh.callTool(tool, input);
      log({ tool, input, kind, ok: true });
      return value;
    } catch (error) {
      log({ tool, input, kind, ok: false, why: error.message });
      throw error;
    }
  };
}

// The full Deco tool set, under the name other sessions will see.
export async function openLink(name) {
  mkdirSync(LOGS, { recursive: true, mode: 0o700 });
  const { MeshMcpServer } = await import(pathToFileURL(join(DECO, 'ouroboros/deco/mesh/tools/mcp.mjs')).href);
  // Another window, or a helper that has only just closed, may still hold the first number.
  const open = (n) => {
    const free = name.replace(/\d+$/, n);
    process.env.DECO_BUS_NAME = free;
    const mesh = new MeshMcpServer({ mode: 'owner' });
    try {
      mesh.bus.start({ name: free });
      return mesh;
    } catch (error) {
      if (error.code !== 'name_taken' || n >= 20) throw error;
      return open(n + 1);
    }
  };
  const mesh = open(1);
  const link = createLink({ mesh, log: (entry) => appendFileSync(join(LOGS, 'calls.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 }) });
  return Object.assign(link, { stop: () => mesh.stop() });
}
