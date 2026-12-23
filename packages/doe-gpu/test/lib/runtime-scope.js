// Which integration tests are about the C runtime itself, and why.
//
// This is the only place a test is held back from the JavaScript runtime. A rule
// reads the test's source, so a test leaves the list when it stops using the C
// extension. A test of WebGPU behaviour never belongs here, even when it fails.

const C_RUNTIME_RULES = Object.freeze([
  { pattern: /native-addon-test-helper|createNativeDirect/, reason: "calls the C runtime's Node addon directly" },
  { pattern: /createDoeRuntime/, reason: 'runs the C command-line programs' },
  { pattern: /installed-native-provider|C package|bin\/doe-c-manifest/, reason: 'installs the C platform package' },
  { pattern: /DOE_BUN_WEBGPU_BACKEND/, reason: "selects between the C provider's two Bun bindings" },
]);

const WRAPPED_TEST = /^import '\.\/(test-integration-[\w-]+\.js)';$/m;

// Failures whose cause is known and whose fix is still to come. A note explains
// the result in the table; it never changes it.
const KNOWN_FAILURES = Object.freeze([
  { test: 'test-integration-unobserved-errors.js', runtime: 'c',
    reason: 'without an error scope or listener the C wrapper throws a validation error; WebGPU section 22.3 never does' },
  { test: 'test-integration-shader-semantics.js', runtime: 'c',
    reason: 'the C compiler rejects `override N: u32 = 6u; var<private> value: u32 = N;`, which WGSL allows' },
]);

/** Why `runtime` is known to fail a test, or null. */
function knownFailure(test, runtime) {
  return KNOWN_FAILURES.find(entry => entry.test === test && entry.runtime === runtime)?.reason ?? null;
}

/** The reason a test is specific to the C runtime, or null. `readTest` returns the source of a test file. */
function cRuntimeOnlyReason(fileName, readTest) {
  const source = readTest(fileName);
  const reason = C_RUNTIME_RULES.find(({ pattern }) => pattern.test(source))?.reason;
  // A test that only runs another test under a second host is about the same thing.
  const wrapped = source.match(WRAPPED_TEST)?.[1];
  return reason ?? (wrapped ? cRuntimeOnlyReason(wrapped, readTest) : null);
}

export { C_RUNTIME_RULES, KNOWN_FAILURES, cRuntimeOnlyReason, knownFailure };
