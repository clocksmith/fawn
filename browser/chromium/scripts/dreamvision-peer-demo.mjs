#!/usr/bin/env node
/**
 * Slide 13 live demo bridge: Phone request -> Reploid peer -> Desktop DreamVision preview.
 *
 * Serves browser/chromium/resources/ so:
 *   - Desktop opens  http://<host>:<port>/dreamvision/index.html
 *   - Phone opens    http://<host>:<port>/dreamvision/phone.html
 *
 * When a phone posts a request to POST /api/phone-request:
 *   - If --peer-url is provided (e.g. a live Reploid / OpenAI-compatible chat completions endpoint),
 *     queries that peer for two contrasting gravity values in [-50, 50].
 *   - Otherwise runs the deterministic local Reploid peer policy (labeled peerSource: "local-peer").
 *   - Pushes the proposal over SSE (/api/peer-events) to Desktop DreamVision, which previews both
 *     settings from copies of the current GPU textures without changing the original drawing until
 *     the user clicks Apply.
 *   - Desktop posts Apply / Discard back to POST /api/decision, which streams live confirmation
 *     back to the phone.
 */
import http from 'node:http';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const RESOURCES_ROOT = resolve(__dirname, '../resources');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function clampGravity(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return null;
  return Math.max(-50, Math.min(50, n));
}

/** Deterministic local Reploid peer policy when no remote chat-completions peer URL is configured. */
export function selectLocalPeerGravities(prompt) {
  const text = String(prompt || '').toLowerCase();
  let g0 = 14;
  let g1 = -38;
  let rationale = 'Contrasting gentle upward lift (+14) against strong downward pull (-38).';
  if (text.includes('soft') && text.includes('strong')) {
    g0 = -12;
    g1 = 36;
    rationale = 'Contrasting soft downward drift (-12) against strong upward buoyancy (+36).';
  } else if (text.includes('extreme') || text.includes('max')) {
    g0 = -45;
    g1 = 45;
    rationale = 'Extreme symmetric contrast (-45 vs +45) from the same checkpoint.';
  } else if (text.includes('subtle') || text.includes('calm') || text.includes('mild')) {
    g0 = -10;
    g1 = 10;
    rationale = 'Subtle symmetric drift (-10 vs +10) around neutral buoyancy.';
  } else {
    const nums = [...text.matchAll(/-?\d+/g)].map(m => clampGravity(m[0])).filter(v => v !== null);
    if (nums.length >= 2 && nums[0] !== nums[1]) {
      g0 = nums[0];
      g1 = nums[1];
      rationale = `Parsed explicit requested pair [${g0}, ${g1}] within [-50, 50].`;
    }
  }
  return {
    peerId: 'reploid-peer@local',
    peerSource: 'local-peer',
    gravities: [g0, g1],
    rationale,
  };
}

/**
 * Classify a remote chat-completions reply.
 * Never trust self-reported fields from the endpoint: return "Remote endpoint"
 * unless an explicit Reploid cryptographic receipt verifier is supplied and
 * confirms the signature, serving peer, matching model, and engine.
 */
export function classifyRemotePeerIdentity(data, { requestedModel = null, verifyReploidReceipt = null } = {}) {
  const responseModel = typeof data?.model === 'string' && data.model.trim() ? data.model.trim() : null;
  if (typeof verifyReploidReceipt === 'function' && data?.reploid) {
    const verified = verifyReploidReceipt(data.reploid, { requestedModel });
    if (verified && verified.signatureValid === true
      && typeof verified.peerId === 'string' && verified.peerId.trim()
      && typeof verified.model === 'string' && verified.model.trim()
      && (!requestedModel || verified.model === requestedModel)) {
      const engine = typeof verified.engine === 'string' ? verified.engine.trim().toLowerCase() : '';
      return {
        peerId: verified.peerId.trim(),
        peerSource: engine === 'doppler' ? 'Reploid + Doppler' : 'Reploid peer',
        model: verified.model.trim(),
        verifiedReceipt: true,
      };
    }
  }
  return {
    peerId: 'Remote endpoint',
    peerSource: 'Remote endpoint',
    model: responseModel,
    verifiedReceipt: false,
  };
}

async function queryRemotePeer({ peerUrl, peerModel, prompt }) {
  const res = await fetch(peerUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: peerModel || 'default',
      temperature: 0.2,
      max_tokens: 120,
      messages: [
        {
          role: 'system',
          content: 'You are a Reploid peer tuning DreamVision fluid gravity. Reply with strict JSON only: {"gravities":[intA,intB],"rationale":"short string"}. Both integers must be between -50 and 50 and distinct.',
        },
        { role: 'user', content: prompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Peer HTTP ${res.status}`);
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content ?? '';
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('Peer response did not contain JSON.');
  const parsed = JSON.parse(match[0]);
  const pair = Array.isArray(parsed.gravities) ? parsed.gravities.map(clampGravity) : [];
  if (pair.length !== 2 || pair.some(v => v === null) || pair[0] === pair[1]) {
    throw new Error(`Peer returned invalid gravities: ${JSON.stringify(parsed.gravities)}`);
  }
  const identity = classifyRemotePeerIdentity(data, { requestedModel: peerModel });
  return {
    ...identity,
    gravities: pair,
    rationale: String(parsed.rationale || 'Returned by remote endpoint.'),
  };
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 32768) {
        req.destroy();
        rejectBody(new Error('Request body too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (err) {
        rejectBody(err);
      }
    });
    req.on('error', rejectBody);
  });
}

export function startDreamvisionPeerServer({
  host = '127.0.0.1',
  port = 0,
  peerUrl = null,
  peerModel = null,
} = {}) {
  const sseClients = new Set();
  const history = [];

  function broadcast(eventName, payload) {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      res.write(frame);
    }
  }

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && urlPath === '/api/peer-events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('event: connected\ndata: {"ok":true}\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'POST' && urlPath === '/api/phone-request') {
      try {
        const body = await readJsonBody(req);
        const prompt = String(body.prompt || '').trim();
        if (!prompt) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Prompt is required.' }));
          return;
        }
        const peerResult = peerUrl
          ? await queryRemotePeer({ peerUrl, peerModel, prompt })
          : selectLocalPeerGravities(prompt);
        const proposal = {
          requestId: randomUUID(),
          prompt,
          ...peerResult,
          createdAt: new Date().toISOString(),
          decision: null,
        };
        history.push(proposal);
        broadcast('proposal', proposal);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(proposal));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/api/decision') {
      try {
        const body = await readJsonBody(req);
        const entry = history.find(item => item.requestId === body.requestId);
        const decision = body.decision === 'applied' ? 'applied' : 'discarded';
        const gravity = typeof body.gravity === 'number' && Number.isFinite(body.gravity) ? body.gravity : null;
        const payload = {
          requestId: body.requestId,
          decision,
          gravity,
          decidedAt: new Date().toISOString(),
        };
        if (entry) entry.decision = payload;
        broadcast('decision', payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'GET' && urlPath === '/api/history') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ history }));
      return;
    }

    const mapped = urlPath === '/' ? '/dreamvision/index.html' : urlPath;
    const filePath = resolve(RESOURCES_ROOT, '.' + mapped);
    if (!filePath.startsWith(RESOURCES_ROOT) || !existsSync(filePath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(readFileSync(filePath));
  });

  return new Promise((resolveServer, rejectServer) => {
    server.on('error', rejectServer);
    server.listen(port, host, () => {
      const addr = server.address();
      resolveServer({
        server,
        port: addr.port,
        baseUrl: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${addr.port}`,
        history,
        close: () => new Promise(done => {
          for (const res of sseClients) res.end();
          sseClients.clear();
          server.close(() => done());
        }),
      });
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => {
    const prefix = `--${name}=`;
    const found = process.argv.find(a => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : fallback;
  };
  const host = arg('host', '0.0.0.0');
  const port = Number.parseInt(arg('port', '8790'), 10);
  const peerUrl = arg('peer-url', null);
  const peerModel = arg('peer-model', null);
  const running = await startDreamvisionPeerServer({ host, port, peerUrl, peerModel });
  const lanIp = Object.values(os.networkInterfaces()).flat()
    .find(iface => iface && iface.family === 'IPv4' && !iface.internal)?.address || '127.0.0.1';
  console.log(`Slide 13 DreamVision peer bridge listening on port ${running.port}`);
  console.log(`  Desktop: http://127.0.0.1:${running.port}/dreamvision/index.html`);
  console.log(`  Phone:   http://${lanIp}:${running.port}/dreamvision/phone.html`);
  if (peerUrl) console.log(`  Peer:    ${peerUrl} (model=${peerModel || 'default'})`);
  else console.log('  Peer:    local deterministic Reploid peer (pass --peer-url=<url> for remote LLM peer)');
}
