// Convert the pinned MediaPipe selfie segmenter (Apache-2.0) into fawn-person.bin:
// a little-endian u32 header length, a JSON graph, then half-precision weights.
// node build-fawn-person.mjs selfie_segmenter.tflite ../resources/fawn-person.bin
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const SOURCE_SHA256 = '191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b';
const [input, output] = process.argv.slice(2);
if (!input || !output) throw Error('Expected a source .tflite and an output path');
const bytes = readFileSync(input);
if (createHash('sha256').update(bytes).digest('hex') !== SOURCE_SHA256) throw Error('Unexpected source model');

// The few FlatBuffer accessors this model needs.
const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
const u32 = at => view.getUint32(at, true), i32 = at => view.getInt32(at, true), u16 = at => view.getUint16(at, true);
const table = at => {
  const vtable = at - i32(at), fields = (u16(vtable) - 4) / 2;
  return id => (id < fields && u16(vtable + 4 + 2 * id) ? at + u16(vtable + 4 + 2 * id) : 0);
};
const follow = at => at + u32(at);
const vector = at => (at ? { length: u32(follow(at)), start: follow(at) + 4 } : { length: 0, start: 0 });
const tables = at => { const v = vector(at); return Array.from({ length: v.length }, (_, i) => table(follow(v.start + 4 * i))); };
const ints = at => { const v = vector(at); return Array.from({ length: v.length }, (_, i) => i32(v.start + 4 * i)); };
const int8 = at => (at ? view.getInt8(at) : 0), int = (at, fallback) => (at ? i32(at) : fallback);

const model = table(u32(0));
const codes = tables(model(1)).map(code => Math.max(int8(code(0)), int(code(3), 0)));
const graph = tables(model(2))[0];
const buffers = tables(model(4)).map(buffer => vector(buffer(0)));
const tensors = tables(graph(0)).map(tensor => ({ shape: ints(tensor(0)), type: int8(tensor(1)), buffer: int(tensor(2), 0) }));
const operations = tables(graph(3)).map(operation => ({
  code: codes[int(operation(0), 0)], in: ints(operation(1)), out: ints(operation(2)),
  options: operation(4) ? table(follow(operation(4))) : () => 0,
}));
const [ADD, POOL, CONV, DEPTHWISE, DEQUANTIZE, LOGISTIC, MUL, RELU, RESIZE, CUSTOM, HARDSWISH] =
  [0, 1, 3, 4, 6, 14, 18, 19, 23, 32, 117];
const ACTIVATION = { [RELU]: 'relu', [LOGISTIC]: 'sigmoid', [HARDSWISH]: 'hardswish' };

const stored = new Map(operations.filter(op => op.code === DEQUANTIZE).map(op => [op.out[0], tensors[op.in[0]]]));
const uses = new Map();
for (const op of operations) for (const id of op.in) uses.set(id, (uses.get(id) ?? 0) + 1);
const weights = [];
let weightCount = 0;
function store(id) {
  const tensor = stored.get(id);
  if (tensor?.type !== 1) throw Error(`Tensor ${id} is not half precision`);
  const { start, length } = buffers[tensor.buffer];
  const offset = weightCount;
  weights.push(bytes.subarray(start, start + length));
  weightCount += length / 2;
  return offset;
}
const steps = [];
const layers = operations.filter(op => op.code !== DEQUANTIZE);
for (let i = 0; i < layers.length; i++) {
  const op = layers[i];
  const step = { in: [op.in[0]], out: op.out[0], act: '' };
  if ([CONV, DEPTHWISE, CUSTOM].includes(op.code)) {
    const shape = tensors[op.in[1]].shape;
    step.op = { [CONV]: 'conv', [DEPTHWISE]: 'depthwise', [CUSTOM]: 'transpose' }[op.code];
    step.kernel = shape[1];
    step.stride = op.code === CUSTOM ? 2 : int(op.options(1), 1);
    step.weights = store(op.in[1]);
    step.bias = store(op.in[2]);
    const next = layers[i + 1];
    if (ACTIVATION[next?.code] && next.in[0] === step.out && uses.get(step.out) === 1) {
      step.act = ACTIVATION[next.code];
      step.out = next.out[0];
      i++;
    }
  } else if (ACTIVATION[op.code]) { step.op = 'activate'; step.act = ACTIVATION[op.code]; }
  else if (op.code === ADD || op.code === MUL) { step.op = op.code === ADD ? 'add' : 'mul'; step.in = op.in; }
  else if (op.code === POOL) step.op = 'pool';
  else if (op.code === RESIZE) step.op = 'resize';
  else throw Error(`Unsupported operation ${op.code}`);
  steps.push(step);
}
const used = new Set(steps.flatMap(step => [...step.in, step.out]));
const header = Buffer.from(JSON.stringify({
  source: `mediapipe selfie_segmenter float16 sha256:${SOURCE_SHA256}`, license: 'Apache-2.0',
  input: ints(graph(1))[0], output: steps.at(-1).out, weightCount,
  shapes: Object.fromEntries([...used].map(id => [id, tensors[id].shape.slice(1)])), steps,
}));
const padding = Buffer.alloc((4 - (header.length % 4)) % 4, ' ');
const length = Buffer.alloc(4);
length.writeUInt32LE(header.length + padding.length);
writeFileSync(output, Buffer.concat([length, header, padding, ...weights]));
console.log(`${steps.length} steps, ${weightCount} weights`);
