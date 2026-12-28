// AMI Meeting Corpus individual headsets, CC BY 4.0, https://groups.inf.ed.ac.uk/ami/corpus/
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RATE } from './forecast.mjs';

const root = process.env.AMI || join(homedir(), '.local/share/deco/speech/ami');
const read = name => JSON.parse(readFileSync(join(root, name), 'utf8'));
const { train, dev } = read('split.json');
const index = read('segments.json');
function tracks(meetings) {
  return meetings.flatMap(meeting => [0, 1, 2, 3].map(i => meeting + '.Headset-' + i));
}
const speakers = new Set(tracks(train).map(key => index[key].speaker));
if (tracks(dev).some(key => speakers.has(index[key].speaker))) throw Error('Speaker overlap');

export function* utterances(part) {
  if (part !== 'train' && part !== 'dev') throw Error('Expected train or dev');
  for (const key of tracks(part === 'train' ? train : dev)) {
    const bytes = readFileSync(join(root, 'segments', key + '.s16'));
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
    const { speaker, segments } = index[key];
    for (const [a, b] of segments) {
      const start = Math.ceil(a * RATE), end = Math.min(pcm.length, Math.floor(b * RATE));
      if (end - start >= 0.65 * RATE) {
        yield { key, start, speaker, samples: Float32Array.from(pcm.subarray(start, end), x => x / 32768) };
      }
    }
  }
}
