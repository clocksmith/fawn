// Every optional shader and format feature that this machine's adapter offers, with exact values. It uses the same
// environment as the frontend tests: build the library first with node build-host-library.js.
import { test } from 'node:test';
import { createGPU } from './provider.js';
import { deviceTest } from './tests/frontend-fixture.js';
import { SHADER_FEATURE_CASES } from './tests/shader-feature-cases.js';

const adapter = await createGPU().requestAdapter().catch(() => null);
for (const [name, body] of Object.entries(SHADER_FEATURE_CASES)) {
  if (adapter?.features.has(name)) deviceTest(`feature ${name}`, body, { requiredFeatures: [name] });
  else test.skip(`feature ${name}: this adapter lacks it`, () => {});
}
