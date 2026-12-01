// Browser host services for managed standard WebGPU programs.
import schema from '../assets/compute-program.schema.json' with { type: 'json' };
import { sha256 } from './sha256-web.js';

const textEncoder = new TextEncoder();
const browserProgramPlatform = Object.freeze({
  schema,
  now: () => performance.now(),
  randomUUID: () => crypto.randomUUID(),
  yieldTask: () => new Promise((resolve) => setTimeout(resolve, 0)),
  hashBytes: (value) => sha256(typeof value === 'string' ? textEncoder.encode(value) : value),
});

export { browserProgramPlatform };
