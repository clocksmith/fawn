// Bundle the call extension and the page's voice worklet (resources/fawn-voice-worklet.js). Usage: ESBUILD=<esbuild package folder> node build-fawn-call.mjs [output folder]
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.resolve(process.argv[2] ?? path.join(root, 'out/fawn-call'));
const folder = process.env.ESBUILD ?? path.resolve(root, '../../../doppler/node_modules/esbuild');
const { build } = await import(pathToFileURL(path.join(folder, 'lib/main.js')));
const page = await readFile(path.join(root, 'resources/fawn-cycle.html'), 'utf8');
const logo = page.match(/<svg class="brand-logo" viewBox="([^"]+)"[\s\S]*?<\/svg>/);
const mark = { viewBox: logo[1], paths: [...logo[0].matchAll(/ d="([^"]+)"/g)].map(match => match[1]) };
await mkdir(output, { recursive: true });
// The companion listens with Jinxycat's own analysis and stop gate, bundled from the Simulatte checkout.
const unison = path.resolve(process.env.JINXYCAT ?? path.join(root, '../../../simulatte/public/jinxycat'), 'unison.mjs');
const worklet = path.join(root, 'resources/fawn-voice-worklet.js');
for (const [name, outfile] of [...['call.js', 'bridge.js', 'popup.js'].map(name => [name, path.join(output, name)]), ['voice-worklet.js', worklet]]) await build({
  entryPoints: [path.join(root, 'extension', name)], outfile,
  bundle: true, format: 'iife', target: 'chrome121', minify: true, loader: { '.bin': 'binary' },
  legalComments: 'none', alias: { 'jinxycat-unison': unison }, logLevel: 'warning',
  plugins: [{ name: 'fawn-logo', setup(b) {
    b.onResolve({ filter: /^fawn-logo$/ }, () => ({ path: 'fawn-logo', namespace: 'fawn' }));
    b.onLoad({ filter: /.*/, namespace: 'fawn' }, () => ({ contents: JSON.stringify(mark), loader: 'json' }));
  } }],
});
for (const file of ['manifest.json', 'popup.html', 'icon-128.png']) await copyFile(path.join(root, 'extension', file), path.join(output, file));
const license = path.join(root, 'resources/fawn-voice-worklet.LICENSE.txt');
await copyFile(path.resolve(path.dirname(unison), '../../LICENSE'), license);
await copyFile(license, path.join(output, 'jinxycat.LICENSE.txt'));
await copyFile(worklet, path.join(output, 'voice-worklet.js'));
await copyFile(path.join(root, 'resources/fawn-person.LICENSE.txt'), path.join(output, 'fawn-person.LICENSE.txt'));
console.log(output);
