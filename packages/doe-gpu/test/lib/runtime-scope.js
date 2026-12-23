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

/** The reason a test's source is specific to the C runtime, or null. */
function cRuntimeOnlyReason(source) {
  return C_RUNTIME_RULES.find(({ pattern }) => pattern.test(source))?.reason ?? null;
}

export { C_RUNTIME_RULES, cRuntimeOnlyReason };
