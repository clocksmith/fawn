// What every runtime must see in the exceptions that WebGPU rejects with. Needs no device.
//   node --test gpu-errors.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GPUPipelineError, abortError, domException, operationError } from './gpu-errors.js';

const MESSAGE = 'nothing to pop';
const ERRORS = {
  AbortError: () => abortError(MESSAGE),
  GPUPipelineError: () => new GPUPipelineError(MESSAGE, { reason: 'validation' }),
  NotSupportedError: () => domException(MESSAGE, 'NotSupportedError'),
  OperationError: () => operationError(MESSAGE),
};

for (const [name, create] of Object.entries(ERRORS)) {
  test(`${name} is a DOMException that says where it came from`, () => {
    const error = create();
    assert.ok(error instanceof DOMException && error instanceof Error);
    assert.equal(error.name, name);
    assert.equal(error.message, MESSAGE);
    assert.match(error.stack, new RegExp(MESSAGE));
    assert.match(error.stack, /gpu-errors\.test\.js/);
    assert.deepEqual(Object.keys(error), []);
  });
}

test('a DOMException keeps its cause', () => {
  const cause = new Error('the driver says no');
  const error = domException(MESSAGE, { name: 'OperationError', cause });
  assert.equal(error.name, 'OperationError');
  assert.equal(error.cause, cause);
});
