import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgent } from './agent.mjs';

// Stands in for Claude Code: says what it was asked, or waits for ever.
const command = join(mkdtempSync(join(tmpdir(), 'agent-')), 'claude');
writeFileSync(command, `#!${process.execPath}
const out = (value) => console.log(JSON.stringify(value));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const text = JSON.parse(line).message.content;
  if (text === 'crash') { console.error('no sign-in'); process.exit(1); }
  out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__deco__mesh_lane' } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
  if (text !== 'wait') out({ type: 'result', is_error: false });
});
`);
chmodSync(command, 0o755);
const all = async (stream) => { const pieces = []; for await (const piece of stream) pieces.push(piece); return pieces; };

test('an answer streams, then ends, and the next one works', async (t) => {
  const agent = createAgent({ command });
  t.after(() => agent.close());
  const [using, say, done] = await all(agent.ask('hello'));
  assert.deepEqual([using, say], [{ using: 'mesh_lane' }, { say: 'hello' }]);
  assert.equal(done.ok, true);
  const [, second] = await all(agent.ask('and two', { recent: ['what about one'] }));
  assert.match(second.say, /- what about one\n\nNow: and two$/);
});

test('stop ends it at once, a crash is reported, and it recovers from both', async (t) => {
  const agent = createAgent({ command });
  t.after(() => agent.close());
  const pieces = [];
  for await (const piece of agent.ask('wait')) { pieces.push(piece); if (piece.say) agent.stop(); }
  assert.equal(pieces.at(-1).why, 'stopped');
  const crashed = (await all(agent.ask('crash'))).at(-1);
  assert.deepEqual([crashed.ok, crashed.why], [false, 'no sign-in']);
  assert.equal((await all(agent.ask('again'))).at(-1).ok, true);
});
