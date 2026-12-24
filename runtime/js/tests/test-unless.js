// Skips a test, with its reason in view, on every host. Bun runs a test in spite of node:test's `skip` option and has no
// `context.skip()`, so the reason must be known before the test is registered.
import { test } from 'node:test';

/** `test` itself, or, with a `reason`, a function that registers the test as skipped and names the reason. */
function testUnless(reason) {
  return reason ? (name, body) => test.skip(`${name} (${reason})`, body) : test;
}

export { testUnless };
