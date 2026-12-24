// Runs any program on D3D12 with the debug layer on, and makes it fail when the layer reports something:
//   node --import ./tests/d3d12-debug-layer.js ...
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { D3D12Driver } from '../d3d12-driver.js';
import { resolveHostLibrary } from '../host-library.js';
import { debugMessages } from './d3d12-fixture.js';

const native = createRequire(import.meta.url)(resolveHostLibrary('d3d12')).openTransport();
assert.equal(native.debug(), 0, native.error()); // on for the whole process, so also for transports opened later
native.close();

for (const name of ['submit', 'close']) {
  const method = D3D12Driver.prototype[name];
  D3D12Driver.prototype[name] = function (...args) {
    const report = () => {
      const messages = debugMessages(this);
      if (messages.length === 0) return;
      console.error(messages.join('\n'));
      process.exitCode = 1;
    };
    if (name === 'close') report(); // the device is gone afterwards
    const result = method.apply(this, args);
    if (name === 'submit') report();
    return result;
  };
}
