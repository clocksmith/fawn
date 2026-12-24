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

/** The reason a test is specific to the C runtime, or null. `readTest` returns the source of a test file. */
function cRuntimeOnlyReason(fileName, readTest) {
  const source = readTest(fileName);
  const reason = C_RUNTIME_RULES.find(({ pattern }) => pattern.test(source))?.reason;
  // A test that only runs another test under a second host is about the same thing.
  const wrapped = source.match(WRAPPED_TEST)?.[1];
  return reason ?? (wrapped ? cRuntimeOnlyReason(wrapped, readTest) : null);
}

export { C_RUNTIME_RULES, cRuntimeOnlyReason };
