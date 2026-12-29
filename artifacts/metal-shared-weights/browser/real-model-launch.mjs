import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function isWindowsPe(binary) {
  if (path.extname(binary).toLowerCase() !== '.exe') return false;
  const size = fs.statSync(binary).size;
  if (size < 64) return false;
  const fd = fs.openSync(binary, 'r');
  try {
    const dos = Buffer.alloc(64);
    if (fs.readSync(fd, dos, 0, 64, 0) < 64) return false;
    if (dos[0] !== 0x4d || dos[1] !== 0x5a) return false; // MZ
    const peOffset = dos.readUInt32LE(0x3c);
    if (peOffset < 64 || peOffset + 4 > size) return false;
    const sig = Buffer.alloc(4);
    if (fs.readSync(fd, sig, 0, 4, peOffset) < 4) return false;
    return sig[0] === 0x50 && sig[1] === 0x45 && sig[2] === 0x00 && sig[3] === 0x00; // PE\0\0
  } finally {
    fs.closeSync(fd);
  }
}

export function binaryIdentity(file, platform = process.platform) {
  const binary = fs.realpathSync(file);
  if (platform === 'win32') {
    fs.accessSync(binary, fs.constants.R_OK);
    if (!isWindowsPe(binary)) {
      throw new Error(`Expected a Windows PE browser executable (.exe) at ${binary}. A Fawn launcher or wrapper script clears the upload list; set FAWN_REAL_BINARY to chrome.exe.`);
    }
    return { binary, sha256: createHash('sha256').update(fs.readFileSync(binary)).digest('hex') };
  }
  fs.accessSync(binary, fs.constants.X_OK);
  const header = Buffer.alloc(4);
  const fd = fs.openSync(binary, 'r');
  try { fs.readSync(fd, header); } finally { fs.closeSync(fd); }
  // macOS native executables may be single-architecture or universal.
  if (!['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'].includes(header.toString('hex'))) {
    throw new Error(`Expected a macOS browser executable at ${binary}. A Fawn launcher clears the upload list; set FAWN_REAL_BINARY to Contents/MacOS/Chromium-real.`);
  }
  return { binary, sha256: createHash('sha256').update(fs.readFileSync(binary)).digest('hex') };
}

export function browserIdentities(arms, env, platform = process.platform) {
  const identities = {};
  if (arms.some((name) => name !== 'stock-chrome')) {
    const file = env.FAWN_REAL_BINARY || env.FAWN_BINARY;
    if (!file) throw new Error('set FAWN_REAL_BINARY to the patched browser executable');
    identities.fawn = binaryIdentity(file, platform);
  }
  if (!arms.includes('stock-chrome')) return identities;
  if (!env.CHROME_BINARY) throw new Error('set CHROME_BINARY to a dedicated unpatched Chrome for Testing or stock Chromium executable');
  const stock = binaryIdentity(env.CHROME_BINARY, platform);
  const file = stock.binary;
  if (platform === 'win32') {
    const name = path.basename(file).toLowerCase();
    const sameAsFawn = identities.fawn?.binary.toLowerCase() === file.toLowerCase();
    const wrapped = ['chrome-real.exe', 'chrome.fawn-doe-wrapped'].some((marker) => fs.existsSync(path.join(path.dirname(file), marker)));
    if (!['chrome.exe', 'chromium.exe'].includes(name) || wrapped || sameAsFawn) {
      throw new Error('CHROME_BINARY must be a dedicated unpatched Chrome for Testing or stock Chromium executable, separate from Fawn and everyday Chrome');
    }
    if (!/^[a-f0-9]{64}$/i.test(env.STOCK_CHROMIUM_SHA256 || '') || stock.sha256 !== env.STOCK_CHROMIUM_SHA256.toLowerCase()) {
      throw new Error('STOCK_CHROMIUM_SHA256 must match the executable from the independently obtained unpatched Chromium distribution');
    }
    identities.stock = stock;
    return identities;
  }
  const app = path.resolve(path.dirname(file), '..', '..');
  const name = path.basename(file);
  if (file !== path.join(app, 'Contents', 'MacOS', name) ||
      !['Google Chrome for Testing', 'Chromium'].includes(name) ||
      ['Chromium-real', 'Chromium.fawn-doe-wrapped'].some((marker) => fs.existsSync(path.join(path.dirname(file), marker))) ||
      identities.fawn?.binary === file) {
    throw new Error('CHROME_BINARY must be a dedicated unpatched Chrome for Testing or stock Chromium app, separate from Fawn and everyday Chrome');
  }
  if (name === 'Google Chrome for Testing') {
    if (env.STOCK_CFT_ARCHIVE) {
      execFileSync('python3', [fileURLToPath(new URL('./verify-stock-cft.py', import.meta.url)), env.STOCK_CFT_ARCHIVE, app]);
    } else {
      execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV"', app]);
    }
  } else if (!/^[a-f0-9]{64}$/i.test(env.STOCK_CHROMIUM_SHA256 || '') || stock.sha256 !== env.STOCK_CHROMIUM_SHA256.toLowerCase()) {
    throw new Error('STOCK_CHROMIUM_SHA256 must match the executable from the independently obtained unpatched Chromium distribution');
  }
  identities.stock = stock;
  return identities;
}

// A patched framework can sit behind an unchanged Chromium app executable.
export async function verifyStockProtocol(endpoint) {
  const address = new URL('/json/protocol', endpoint);
  address.protocol = 'http:';
  const response = await fetch(address, {signal: AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error(`stock browser protocol lookup failed (HTTP ${response.status})`);
  const protocol = await response.json();
  const commands = protocol.domains?.find((domain) => domain.domain === 'Browser')?.commands;
  if (!Array.isArray(commands) || !commands.some(({name}) => name === 'getVersion')) throw new Error('stock browser lacks the expected Browser protocol');
  if (commands.some(({name}) => /^fawn/i.test(name))) throw new Error('stock browser exposes a Fawn-specific Browser command');
}

export function launch(binary, args, env, timeout = 30000) {
  const child = spawn(binary, args, {stdio: ['ignore', 'ignore', 'pipe'], env});
  const chunks = [];
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({code, signal})));
  const endpoint = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('browser did not report a debugging endpoint')), timeout);
    let pending = '';
    let watching = true;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      chunks.push(chunk);
      if (!watching) return;
      pending += chunk;
      const match = pending.match(/DevTools listening on (ws:\/\/[^\s]+)\s/);
      if (match) {
        clearTimeout(timer);
        watching = false;
        resolve(match[1]);
      }
      pending = pending.slice(pending.lastIndexOf('\n') + 1);
    });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    closed.then(({code, signal}) => {
      clearTimeout(timer);
      reject(new Error(`browser exited before endpoint (${signal || code})`));
    });
  });
  return {
    child, endpoint, stderr: () => chunks.join(''),
    async close() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const kill = setTimeout(() => child.kill('SIGKILL'), 3000);
      try { return await closed; } finally { clearTimeout(kill); }
    }
  };
}
