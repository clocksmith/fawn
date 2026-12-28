// Doppler: Gemma 3 270M answers the frozen long-output prompt. The sample is the complete generation.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const CONTRACT = new URL('../../doppler-generation/complete-generation-v2.json', import.meta.url);
const CASE = 'short_prompt_long_output';

async function run({ path, step, begin, onCleanup }) {
  const { load } = await import('dopplerx/compat');
  const { cases, generation: { eosTokenIds, ...generation } } = JSON.parse(readFileSync(CONTRACT, 'utf8'));
  const { prompt, maxTokens, stopSequences } = cases.find(({ id }) => id === CASE);
  const model = await load({ url: `${pathToFileURL(path('gemma')).href}/` }, { cache: false, isolatedLoader: true, onProgress() {} });
  onCleanup(() => model.unload());
  let text;
  do {
    begin();
    text = '';
    for await (const piece of model.generate(prompt, { ...generation, maxTokens, stopSequences })) text += piece;
  } while (!step());
  return Float32Array.from(text, character => character.codePointAt(0));
}

export { run };
