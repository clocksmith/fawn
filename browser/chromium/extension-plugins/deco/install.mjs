// Adds Deco to a local copy of the Fawn extension, and lets that copy, and no other, start the helper.
//   node install.mjs [built extension folder] [output folder] [folder for Chrome's helper file]
// The copy in the store never contains this.
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const here = import.meta.dirname;
const root = resolve(here, '../..');
const from = resolve(process.argv[2] ?? join(root, 'out/fawn-call'));
const to = resolve(process.argv[3] ?? join(root, 'out/fawn-call-deco'));
const chrome = resolve(process.argv[4] ?? join(homedir(), 'Library/Application Support/Google/Chrome/NativeMessagingHosts'));
const KEY = readFileSync(join(here, 'key.txt'), 'utf8').trim(); // Public half only: it fixes the extension's ID.
const id = [...createHash('sha256').update(Buffer.from(KEY, 'base64')).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

const manifest = JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8'));
if (manifest.background) throw new Error('The extension has its own background worker now; join the two before installing');
if (existsSync(to)) {
  if (!existsSync(join(to, 'deco-gemini.js'))) throw new Error(`${to} is not a copy I made`);
  rmSync(to, { recursive: true });
}
cpSync(from, to, { recursive: true });
copyFileSync(join(here, 'gemini.js'), join(to, 'deco-gemini.js'));
copyFileSync(join(here, 'worker.js'), join(to, 'deco-worker.js'));
manifest.name = `${manifest.name} + Deco`;
manifest.key = KEY;
manifest.permissions = [...new Set([...(manifest.permissions ?? []), 'nativeMessaging'])];
manifest.background = { service_worker: 'deco-worker.js' };
manifest.content_scripts.push({ matches: ['https://gemini.google.com/*'], js: ['deco-gemini.js'], run_at: 'document_idle' });
writeFileSync(join(to, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

// Chrome starts helpers with a bare PATH, so the launcher carries this one.
const launcher = join(to, '..', 'fawn-deco-helper.sh');
const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
writeFileSync(launcher, `#!/bin/sh\nexport PATH=${quote(process.env.PATH)}\nexec ${quote(process.execPath)} ${quote(join(here, 'helper.mjs'))}\n`);
chmodSync(launcher, 0o755);
mkdirSync(chrome, { recursive: true });
writeFileSync(join(chrome, 'one.fawn.deco.json'), `${JSON.stringify({ name: 'one.fawn.deco', description: 'Deco for the Fawn extension', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] }, null, 2)}\n`);
console.log(to);
