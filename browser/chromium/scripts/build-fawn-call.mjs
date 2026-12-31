// Bundle the call extension and Jinxycat Studio. Usage: ESBUILD=<esbuild package folder> node build-fawn-call.mjs [output folder]
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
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
const jinxycat = path.join(root, 'jinxycat');
const worklet = path.join(output, 'voice-worklet.js');
for (const [entry, outfile] of [...['call.js', 'bridge.js', 'popup.js'].map(name => [path.join(root, 'extension', name), path.join(output, name)]), [path.join(jinxycat, 'worklet.js'), worklet]]) await build({
  entryPoints: [entry], outfile,
  bundle: true, format: 'iife', target: 'chrome121', minify: true, loader: { '.bin': 'binary' },
  legalComments: 'none', logLevel: 'warning',
  plugins: [{ name: 'fawn-logo', setup(b) {
    b.onResolve({ filter: /^fawn-logo$/ }, () => ({ path: 'fawn-logo', namespace: 'fawn' }));
    b.onLoad({ filter: /.*/, namespace: 'fawn' }, () => ({ contents: JSON.stringify(mark), loader: 'json' }));
  } }],
});
for (const file of ['manifest.json', 'popup.html', 'icon-128.png']) await copyFile(path.join(root, 'extension', file), path.join(output, file));
await copyFile(path.join(jinxycat, 'LICENSE'), path.join(output, 'jinxycat.LICENSE.txt'));
await copyFile(path.join(root, 'resources/fawn-person.LICENSE.txt'), path.join(output, 'fawn-person.LICENSE.txt'));
// Use the same studio as Simulatte. Only the two shared engines come from this checkout.
const studio = path.resolve(process.env.JINXYCAT_STUDIO ?? path.join(root, '../../../simulatte/public/jinxycat'));
const destination = path.join(output, 'jinxycat');
await mkdir(destination, { recursive: true });
for (const file of [
  'align.mjs', 'app.js', 'calibrate.mjs', 'capture.mjs', 'coreaudio.mjs', 'duet.mjs', 'engine.mjs',
  'follow.mjs', 'icon.svg', 'labels.mjs', 'mascot.mjs', 'measure.mjs', 'partner-daniel.mp3', 'progress.mjs',
  'psola.mjs', 'recorder.mjs', 'replay.mjs', 'stereo.mjs', 'stop.mjs', 'strip.css', 'strip.mjs', 'study.mjs',
  'style.css', 'trial.mjs', 'voice.js',
]) await copyFile(path.join(studio, file), path.join(destination, file));
for (const file of ['live.mjs', 'unison.mjs']) await copyFile(path.join(jinxycat, file), path.join(destination, file));
const lab = path.join(destination, 'waveform');
await mkdir(lab, { recursive: true });
for (const file of ['lab.html', 'lab.mjs', 'compare.mjs', 'capture.mjs', 'timing.mjs', 'samples.mjs', 'samples.json']) {
  await copyFile(path.join(jinxycat, 'experiments/waveform', file), path.join(lab, file));
}
const html = (await readFile(path.join(studio, 'index.html'), 'utf8'))
  .replace(/<!-- DISCOVERY_META_START -->[\s\S]*?<!-- DISCOVERY_META_END -->/, '')
  .replace(/<a href="\.\.\/"><img[^>]*><\/a>/, '<span>Fawn</span>')
  .replace('Jinxycat · Simulatte', 'Jinxycat · Fawn')
  .replace('</footer>', '<a href="./waveform/lab.html" target="_blank" rel="noopener">Waveform Lab</a></footer>')
  .replace('href="./?lab"', 'href="./index.html?lab"');
await writeFile(path.join(destination, 'index.html'), html);
console.log(output);
