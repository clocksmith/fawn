// TensorFlow.js: MobileNet v1 image classification, from a host image to host probabilities.

import { readFileSync } from 'node:fs';

const SHAPE = [1, 224, 224, 3];

async function run({ path, step, begin }) {
  const tf = await import('@tensorflow/tfjs-core');
  await import('@tensorflow/tfjs-backend-webgpu');
  const { loadLayersModel } = await import('@tensorflow/tfjs-layers');
  const model = JSON.parse(readFileSync(path('mobilenet/model.json'), 'utf8'));
  const files = model.weightsManifest.flatMap(group => group.paths);
  const weightData = Uint8Array.from(Buffer.concat(files.map(file => readFileSync(path('mobilenet', file))))).buffer;
  const weightSpecs = model.weightsManifest.flatMap(group => group.weights);
  if (!await tf.setBackend('webgpu')) throw new Error('TensorFlow.js did not start its WebGPU backend');
  const network = await loadLayersModel(tf.io.fromMemory({ modelTopology: model.modelTopology ?? model, weightSpecs, weightData }));
  const image = Float32Array.from({ length: SHAPE.reduce((a, b) => a * b) }, () => Math.random() * 2 - 1);
  let probabilities;
  do {
    begin();
    const input = tf.tensor4d(image, SHAPE), result = network.predict(input);
    probabilities = await result.data();
    input.dispose();
    result.dispose();
  } while (!step());
  return Float32Array.from(probabilities);
}

export { run };
