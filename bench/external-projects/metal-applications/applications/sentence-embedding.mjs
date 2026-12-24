// ONNX Runtime Web: all-MiniLM-L6-v2 on a batch of sentences, from host tokens to host embeddings.

import { readFileSync } from 'node:fs';

const DIMS = [8, 128];
const CLASS_TOKEN = 101, FIRST_WORD = 1000, WORDS = 28000;

/**
 * The Node package of Dawn crashes on views of shared WebAssembly memory, which
 * ONNX Runtime uses for its small writes. Only Dawn gets a copy of those bytes.
 */
function copySharedWrites() {
  const write = GPUQueue.prototype.writeBuffer;
  GPUQueue.prototype.writeBuffer = function (buffer, offset, data, start = 0, size) {
    if (!((data.buffer ?? data) instanceof SharedArrayBuffer)) return write.apply(this, arguments);
    const unit = data.BYTES_PER_ELEMENT ?? 1, from = (data.byteOffset ?? 0) + start * unit;
    const bytes = size === undefined ? data.byteLength - start * unit : size * unit;
    return write.call(this, buffer, offset, new Uint8Array(data.buffer ?? data, from, bytes).slice(), 0, bytes);
  };
}

async function run({ path, step, begin, provider }) {
  if (provider === 'dawn') copySharedWrites();
  const { InferenceSession, Tensor, env } = await import('onnxruntime-web/webgpu');
  env.wasm.numThreads = 1;
  env.logLevel = 'error';
  const session = await InferenceSession.create(readFileSync(path('minilm/model.onnx')), { executionProviders: ['webgpu'] });
  const count = DIMS[0] * DIMS[1];
  const words = BigInt64Array.from({ length: count }, (_, i) =>
    BigInt(i % DIMS[1] === 0 ? CLASS_TOKEN : FIRST_WORD + Math.floor(Math.random() * WORDS)));
  const feeds = {
    input_ids: new Tensor('int64', words, DIMS),
    attention_mask: new Tensor('int64', new BigInt64Array(count).fill(1n), DIMS),
    token_type_ids: new Tensor('int64', new BigInt64Array(count), DIMS),
  };
  let states;
  do {
    begin();
    states = await (await session.run(feeds)).last_hidden_state.getData();
  } while (!step());
  return Float32Array.from(states);
}

export { run };
