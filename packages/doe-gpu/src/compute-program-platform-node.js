// Node host services for managed compute programs.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';

const schema = JSON.parse(readFileSync(
  new URL('../assets/compute-program.schema.json', import.meta.url), 'utf8',
));

const nodeProgramPlatform = Object.freeze({
  schema,
  now: () => performance.now(),
  randomUUID,
  yieldTask: setImmediate,
  hashBytes: (value) => createHash('sha256').update(value).digest('hex'),
});

export { nodeProgramPlatform };
