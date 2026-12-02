#!/usr/bin/env node
// Unit test: plain OpenAI-compatible remote replies must render "Remote endpoint",
// never "Reploid peer" or "Reploid + Doppler" without an explicit serving receipt.
import assert from 'node:assert/strict';
import http from 'node:http';
import { classifyRemotePeerIdentity, startDreamvisionPeerServer } from '../scripts/dreamvision-peer-demo.mjs';

// 1. Direct unit checks on classifyRemotePeerIdentity.
assert.deepEqual(
  classifyRemotePeerIdentity({
    id: 'chatcmpl-1',
    model: 'gemma-3-1b',
    choices: [{ message: { content: '{"gravities":[-15,25],"rationale":"ok"}' } }],
  }),
  { peerId: 'Remote endpoint', peerSource: 'Remote endpoint', model: 'gemma-3-1b' },
  'Plain OpenAI-compatible reply must be classified as Remote endpoint'
);

assert.deepEqual(
  classifyRemotePeerIdentity({
    id: 'chatcmpl-2',
    model: 'inkling-2-mini',
    reploid: { peerId: 'jupiter', model: 'inkling-2-mini', engine: 'doppler-webgpu' },
    choices: [{ message: { content: '{"gravities":[-20,30],"rationale":"ok"}' } }],
  }),
  { peerId: 'jupiter', peerSource: 'Reploid + Doppler', model: 'inkling-2-mini' },
  'Reploid receipt naming serving peer, model, and Doppler engine renders Reploid + Doppler'
);

assert.deepEqual(
  classifyRemotePeerIdentity({
    id: 'chatcmpl-3',
    model: 'qwen-3.5-2b',
    reploid: { peerId: 'bee', model: 'qwen-3.5-2b' },
    choices: [{ message: { content: '{"gravities":[-10,20],"rationale":"ok"}' } }],
  }),
  { peerId: 'bee', peerSource: 'Reploid peer', model: 'qwen-3.5-2b' },
  'Reploid receipt without Doppler confirmation renders Reploid peer (not Reploid + Doppler)'
);

// 2. End-to-end HTTP check against a plain OpenAI-compatible mock server.
const mockOpenAi = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    id: 'chatcmpl-plain',
    object: 'chat.completion',
    model: 'plain-model',
    choices: [{ index: 0, message: { role: 'assistant', content: '{"gravities":[-18,22],"rationale":"contrast"}' } }],
  }));
});
await new Promise(resolve => mockOpenAi.listen(0, '127.0.0.1', resolve));
const mockPort = mockOpenAi.address().port;
const bridge = await startDreamvisionPeerServer({
  host: '127.0.0.1',
  port: 0,
  peerUrl: `http://127.0.0.1:${mockPort}/v1/chat/completions`,
  peerModel: 'plain-model',
});

try {
  const resp = await fetch(`${bridge.baseUrl}/api/phone-request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'try two settings' }),
  });
  assert.equal(resp.status, 200);
  const proposal = await resp.json();
  assert.equal(proposal.peerId, 'Remote endpoint');
  assert.equal(proposal.peerSource, 'Remote endpoint');
  assert.deepEqual(proposal.gravities, [-18, 22]);
  console.log('PASS: plain OpenAI-compatible reply renders Remote endpoint; Reploid receipt required for peer badge');
} finally {
  await bridge.close();
  await new Promise(resolve => mockOpenAi.close(resolve));
}
