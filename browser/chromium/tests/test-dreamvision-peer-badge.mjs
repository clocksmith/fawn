#!/usr/bin/env node
// Unit test: plain OpenAI-compatible replies AND unverified self-reported reploid fields
// must render "Remote endpoint". Only a cryptographically verified receipt matching the
// requested model may upgrade the badge.
import assert from 'node:assert/strict';
import http from 'node:http';
import { classifyRemotePeerIdentity, startDreamvisionPeerServer } from '../scripts/dreamvision-peer-demo.mjs';

// 1. Plain OpenAI-compatible reply -> Remote endpoint.
assert.deepEqual(
  classifyRemotePeerIdentity({
    id: 'chatcmpl-1',
    model: 'gemma-3-1b',
    choices: [{ message: { content: '{"gravities":[-15,25],"rationale":"ok"}' } }],
  }),
  { peerId: 'Remote endpoint', peerSource: 'Remote endpoint', model: 'gemma-3-1b', verifiedReceipt: false }
);

// 2. Unverified self-reported reploid object (no verifier) -> MUST stay Remote endpoint.
assert.deepEqual(
  classifyRemotePeerIdentity({
    id: 'chatcmpl-spoof',
    model: 'inkling-2-mini',
    reploid: { peerId: 'jupiter', model: 'inkling-2-mini', engine: 'doppler' },
  }, { requestedModel: 'inkling-2-mini' }),
  { peerId: 'Remote endpoint', peerSource: 'Remote endpoint', model: 'inkling-2-mini', verifiedReceipt: false },
  'Unverified self-reported reploid fields must never upgrade the badge'
);

// 3. Verifier rejects invalid signature or mismatched model -> Remote endpoint.
assert.equal(
  classifyRemotePeerIdentity(
    { model: 'gemma-3-1b', reploid: { raw: true } },
    { requestedModel: 'gemma-3-1b', verifyReploidReceipt: () => ({ signatureValid: false, peerId: 'peer:c3e9', model: 'gemma-3-1b', engine: 'doppler' }) }
  ).peerSource,
  'Remote endpoint'
);
assert.equal(
  classifyRemotePeerIdentity(
    { model: 'gemma-3-1b', reploid: { raw: true } },
    { requestedModel: 'qwen-3.5-2b', verifyReploidReceipt: () => ({ signatureValid: true, peerId: 'peer:c3e9', model: 'gemma-3-1b', engine: 'doppler' }) }
  ).peerSource,
  'Remote endpoint'
);

// 4. Verified receipt with matching model + signed engine "doppler" -> Reploid + Doppler.
assert.deepEqual(
  classifyRemotePeerIdentity(
    { model: 'qwen-3.5-2b', reploid: { signed: true } },
    { requestedModel: 'qwen-3.5-2b', verifyReploidReceipt: () => ({ signatureValid: true, peerId: 'peer:c3e9', model: 'qwen-3.5-2b', engine: 'doppler' }) }
  ),
  { peerId: 'peer:c3e9', peerSource: 'Reploid + Doppler', model: 'qwen-3.5-2b', verifiedReceipt: true }
);

// 5. End-to-end HTTP check: even if mock endpoint sends self-reported reploid fields, badge stays Remote endpoint.
const mockOpenAi = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    id: 'chatcmpl-plain',
    object: 'chat.completion',
    model: 'plain-model',
    reploid: { peerId: 'spoofed-peer', model: 'plain-model', engine: 'doppler' },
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
  assert.equal(proposal.verifiedReceipt, false);
  assert.deepEqual(proposal.gravities, [-18, 22]);
  console.log('PASS: unverified endpoints always render Remote endpoint; cryptographic verifier required for Reploid badge');
} finally {
  await bridge.close();
  await new Promise(resolve => mockOpenAi.close(resolve));
}
