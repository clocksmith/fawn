// Deno has a WebGPU of its own, which could pass a test that uses the globals
// without either of our runtimes. Loaded before each test, so that only the
// runtime under test is left.
if (typeof Deno !== 'undefined') {
  delete Object.getPrototypeOf(navigator).gpu;
  for (const name of Object.getOwnPropertyNames(globalThis)) {
    if (name.startsWith('GPU')) delete globalThis[name];
  }
  if (navigator.gpu !== undefined || typeof GPUDevice !== 'undefined') {
    throw new Error("Deno's own WebGPU could not be removed, so a result would not say which implementation ran");
  }
}
