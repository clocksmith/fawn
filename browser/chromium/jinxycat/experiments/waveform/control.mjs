// Scorer supplies only a 64 ms prefix and the requested horizon, never a recording path.
import { readFileSync } from 'node:fs';
import { analyse, extend } from './experts.mjs';
import { PAST, RATE } from './samples.mjs';

const data = readFileSync(0);
const x = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
if (x.length % (PAST + 1)) throw Error('Partial control input');
const result = new Float32Array(x.length / (PAST + 1) * 3 * 640);
let cursor = 0;
for (let i = 0; i < x.length; i += PAST + 1) {
  const lead = x[i];
  if (![100, 250].includes(lead)) throw Error('Unsupported control horizon');
  const n = lead * RATE / 1000;
  const an = analyse(x.slice(i + 1, i + PAST + 1));
  for (const a of an.models) {
    for (const v of extend(an.x, a, n + 640).subarray(n)) {
      result[cursor++] = Math.max(-1, Math.min(1, v * an.rms));
    }
  }
}
process.stdout.write(Buffer.from(result.buffer));
