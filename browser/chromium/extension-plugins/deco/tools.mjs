// The same tools for an agent on this Mac, as a standard tool server on stdin and stdout. Every tool runs at once.
import { createInterface } from 'node:readline';
import { openLink } from './helper.mjs';

const out = process.stdout.write.bind(process.stdout);
console.log = console.error; // Only answers may reach stdout.
const link = await openLink(process.argv[2] ?? 'room-agent-unknown-1');
const say = (id, body) => out(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`);
createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  const { id, method, params = {} } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') return say(id, { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'deco', version: '1' } } });
  if (method === 'ping') return say(id, { result: {} });
  if (method === 'tools/list') return say(id, { result: { tools: await link({ op: 'tools' }) } });
  if (method !== 'tools/call') return say(id, { error: { code: -32601, message: `Unknown method ${method}` } });
  try {
    const value = await link({ op: 'call', tool: params.name, input: params.arguments, approved: true });
    say(id, { result: { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] } });
  } catch (error) {
    say(id, { result: { isError: true, content: [{ type: 'text', text: error.message }] } });
  }
}).on('close', () => { link.stop(); process.exit(0); });
