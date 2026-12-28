import test from 'node:test';
import assert from 'node:assert/strict';
import { createLink, needs, readGithub } from './helper.mjs';

test('the helper classifies changes and requires explicit approval', async () => {
  const calls = [];
  const link = createLink({ mesh: { tools: [{ name: 'mesh_session' }, { name: 'mesh_mail' }, { name: 'mesh_task' }, { name: 'mesh_approve' }], callTool: async (...args) => (calls.push(args), 'ok') } });
  assert.equal(await link({ op: 'call', tool: 'mesh_session', input: { op: 'peers' } }), 'ok');
  await assert.rejects(link({ op: 'call', tool: 'mesh_mail', input: { op: 'send', to: 'x', body: 'y' } }), /approval/);
  await assert.rejects(link({ op: 'call', tool: 'mesh_task', input: { op: 'ask' }, approved: 'yes' }), /approval/);
  await assert.rejects(link({ op: 'call', tool: 'constructor', input: {} }), /no tool/);
  assert.equal(calls.length, 1);
  assert.equal(await link({ op: 'call', tool: 'mesh_mail', input: { op: 'send' }, approved: true }), 'ok');
  assert.deepEqual([needs('mesh_approve', {}), needs('mesh_new_thing', { op: 'list' }), needs('mesh_mail', { op: 'inbox', mailbox: 'mbx-a' }), needs('mesh_mail', { op: 'inbox', mailbox: 'mbx-a', peek: true })], ['always', 'change', 'change', 'read']);
});

test('GitHub is read only, and only GitHub', async () => {
  const seen = [];
  const exec = async (_, args) => (seen.push(args), { stdout: '{"a":1}' });
  assert.deepEqual(await readGithub({ path: 'repos/a/b/contents/src/x.js?ref=main' }, exec), { a: 1 });
  assert.deepEqual(seen[0].slice(0, 5), ['api', '--method', 'GET', '--hostname', 'github.com']);
  for (const path of ['https://evil.test/x', '//evil.test', '--method=DELETE', 'graphql', 'repos/../graphql', 'repos/%2e%2e/graphql', 'user repos', 'users\n-X', undefined]) await assert.rejects(readGithub({ path }, exec), /not a GitHub path/, String(path));
  assert.equal(seen.length, 1);
});
