// Adds Deco to the Fawn extension built on this Mac: same extension, one menu. Run it after each build.
//   node install.mjs [built extension folder] [folder for Chrome's helper file]
// A build for other people must not be put through this.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const here = import.meta.dirname;
const folder = realpathSync(resolve(process.argv[2] ?? join(here, '../../out/fawn-call')));
const chrome = resolve(process.argv[3] ?? join(homedir(), 'Library/Application Support/Google/Chrome/NativeMessagingHosts'));
// Chrome names an unpacked extension after its folder, and only that name may start the helper.
const id = [...createHash('sha256').update(folder).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
if (manifest.key) throw new Error('The extension has a fixed ID now; use it here');
if (manifest.background && manifest.background.service_worker !== 'deco-worker.js') throw new Error('The extension has its own background worker now; join the two first');
const TAG = '<script src="deco-popup.js"></script>';
const popup = readFileSync(join(folder, 'popup.html'), 'utf8').replace(`${TAG}\n`, '');
const end = popup.lastIndexOf('</html>');
if (end < 0) throw new Error('I can’t find the end of popup.html');

for (const [file, name] of [['gemini.js', 'deco-gemini.js'], ['worker.js', 'deco-worker.js'], ['popup.js', 'deco-popup.js']]) copyFileSync(join(here, file), join(folder, name));
// Lucia's wall opens as a page of this extension. Her server on this Mac feeds it.
const wall = join(process.env.LUCIA_SERVER || join(here, '../../../../../hatch/lucia/server.mjs'), '../public');
rmSync(join(folder, 'lucia'), { recursive: true, force: true });
if (existsSync(wall)) cpSync(wall, join(folder, 'lucia'), { recursive: true });
writeFileSync(join(folder, 'popup.html'), `${popup.slice(0, end)}${TAG}\n${popup.slice(end)}`);
manifest.permissions = [...new Set([...(manifest.permissions ?? []), 'storage', 'nativeMessaging'])];
manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), 'http://127.0.0.1/*'])];
manifest.background = { service_worker: 'deco-worker.js' };
manifest.content_scripts = [...(manifest.content_scripts ?? []).filter(({ js }) => !js.includes('deco-gemini.js')), { matches: ['https://gemini.google.com/*'], js: ['deco-gemini.js'], run_at: 'document_idle' }];
writeFileSync(join(folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

// Built only when it changes: macOS ties the microphone answer to this exact build.
const app = join(folder, '../Lucia.app');
const source = readFileSync(join(here, 'lucia-app.c'), 'utf8');
const built = join(app, 'Contents/Resources/source.c');
if (process.platform === 'darwin' && (!existsSync(built) || readFileSync(built, 'utf8') !== source)) {
  rmSync(app, { recursive: true, force: true });
  for (const each of ['MacOS', 'Resources']) mkdirSync(join(app, 'Contents', each), { recursive: true });
  writeFileSync(join(app, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>one.fawn.lucia</string>
<key>CFBundleName</key><string>Lucia</string>
<key>CFBundleExecutable</key><string>Lucia</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
<key>NSMicrophoneUsageDescription</key><string>Lucia listens so you can talk to her.</string>
</dict></plist>
`);
  execFileSync('cc', ['-O2', '-o', join(app, 'Contents/MacOS/Lucia'), join(here, 'lucia-app.c')]);
  copyFileSync(join(here, 'lucia-app.c'), built);
  execFileSync('codesign', ['--force', '--sign', '-', app], { stdio: 'ignore' });
}

// Chrome starts helpers with a bare PATH, so the launcher carries this one.
const launcher = join(folder, '..', 'fawn-deco-helper.sh');
const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
writeFileSync(launcher, `#!/bin/sh\nexport PATH=${quote(process.env.PATH)}\nexport LUCIA_APP=${quote(app)}\nexec ${quote(process.execPath)} ${quote(join(here, 'helper.mjs'))}\n`);
chmodSync(launcher, 0o755);
mkdirSync(chrome, { recursive: true });
writeFileSync(join(chrome, 'one.fawn.deco.json'), `${JSON.stringify({ name: 'one.fawn.deco', description: 'Deco for the Fawn extension', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] }, null, 2)}\n`);
console.log(id);
