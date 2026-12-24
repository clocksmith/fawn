// @holoscript/snn-webgpu: a network of leaky integrate-and-fire neurons that
// learns with spike-timing-dependent plasticity. A step ends with its spike count.

import { concatenate } from '../environment.mjs';

const LAYERS = [['input', 2048], ['hidden', 4096], ['output', 4096]];
const PATTERNS = 8, SPIKE_RATE = 0.3, INPUT_CURRENT = 20;

async function run({ step, begin }) {
  const { GPUContext, SNNNetwork } = await import('@holoscript/snn-webgpu');
  const context = new GPUContext();
  await context.initialize();
  const network = new SNNNetwork(context, {
    layers: LAYERS.map(([name, neuronCount]) => ({ name, neuronCount })),
    connections: [['input', 'hidden'], ['hidden', 'output']].map(([from, to]) => ({ from, to, weightInit: 'random', stdpEnabled: true })),
  });
  await network.initialize();
  const size = LAYERS[0][1], spikes = [];
  const patterns = Array.from({ length: PATTERNS }, () => Float32Array.from({ length: size }, () => Number(Math.random() < SPIKE_RATE)));
  const current = new Float32Array(size).fill(INPUT_CURRENT);
  do {
    begin();
    network.setInputSpikes('input', patterns[spikes.length % PATTERNS]);
    network.setSynapticInput('input', current);
    spikes.push((await network.step()).totalSpikes);
  } while (!step());
  const { data } = await network.readConnectionWeights('hidden', 'output');
  return concatenate([spikes, data]);
}

export { run };
