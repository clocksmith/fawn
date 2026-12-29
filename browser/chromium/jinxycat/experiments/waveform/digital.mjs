// Stream 16 kHz mono signed little-endian PCM16. Emit each forecast immediately.
// Output block zero predicts the block beginning 65 ms + delay into the input.
import { pcm16, validateBlock } from './pcm.mjs';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { BLOCK, RATE, PAST, DELAYS, SampleForecast } from './samples.mjs';

const delay = Number(process.argv[2]);
if (!DELAYS.includes(delay)) throw RangeError('Specify a forecast lead in ms from ' + DELAYS.join(', '));
const model = JSON.parse(readFileSync(new URL('./samples.json', import.meta.url)));
const stream = new SampleForecast(model, delay);
// An optional, local candidate shares the same streaming and scoring path.
const module = process.argv[3] && await import(pathToFileURL(process.argv[3]));
const candidate = module?.predict;
const stateful = module?.createPredictor?.(delay);
if (module && typeof candidate !== 'function' && typeof stateful?.step !== 'function') {
  throw new TypeError('Candidate module must export predict(past, ms) or createPredictor(ms)');
}
const past = new Float32Array(PAST);
function push(block) {
  if (stateful) {
    const value = stateful.step(block.slice());
    if ((n + 1) * BLOCK < PAST) return null;
    validateBlock(value, BLOCK);
    return value;
  }
  if (!candidate) return stream.push(block);
  past.copyWithin(0, BLOCK);
  past.set(block, PAST - BLOCK);
  if ((n + 1) * BLOCK < PAST) return null;
  const out = candidate(past.slice(), delay);
  validateBlock(out, BLOCK);
  return out;
}
const blockBytes = BLOCK * 2;
const input = new Float32Array(BLOCK);
const queue = new Array(1 + delay * RATE / 1000 / BLOCK);
const first = Math.ceil(PAST / BLOCK) * BLOCK + delay * RATE / 1000;
let left = Buffer.alloc(0), n = 0, emitted = 0, scored = 0, error = 0, energy = 0;
for await (const chunk of process.stdin) {
  const data = left.length ? Buffer.concat([left, chunk]) : chunk;
  let cursor = 0;
  for (; cursor + blockBytes <= data.length; cursor += blockBytes) {
    for (let i = 0; i < BLOCK; i++) input[i] = data.readInt16LE(cursor + 2 * i) / 32768;
    // Score the previously emitted, quantized forecast as each target arrives.
    const slot = n % queue.length;
    if (queue[slot]) {
      for (let i = 0; i < BLOCK; i++) {
        const y = queue[slot].readInt16LE(i * 2) / 32768;
        error += (y - input[i]) ** 2;
        energy += input[i] ** 2;
      }
      scored += BLOCK;
    }
    const forecast = push(input);
    if (forecast) {
      const output = Buffer.alloc(blockBytes);
      for (let i = 0; i < BLOCK; i++) output.writeInt16LE(pcm16(forecast[i]), i * 2);
      queue[slot] = output;
      emitted += BLOCK;
      if (!process.stdout.write(output)) await once(process.stdout, 'drain');
    }
    n++;
  }
  left = data.subarray(cursor);
}
if (left.length % 2) throw Error('Truncated PCM16 sample');
console.error(JSON.stringify({ leadMs: delay, firstTargetSample: first, emittedSamples: emitted,
  scoredSamples: scored, trailingInputSamples: left.length / 2, relativeMSE: energy ? error / energy : null }));
