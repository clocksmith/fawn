// The process around one application: its packages come from the prepared
// workspace, and WebGPU comes from one provider, installed where a page finds it.

import { registerHooks } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { libraries } from './platform.mjs';

const HARNESS = new URL('./', import.meta.url).href;
const PROVIDERS = Object.keys(libraries);
/** Some applications load one of these over the provider that is already installed. */
const PROVIDER_PACKAGES = ['webgpu', 'doe-gpu'];

/** Resolves the harness's package imports in `workspace`. Returns a path helper. */
function useWorkspace(workspace) {
  const parentURL = pathToFileURL(join(resolve(workspace), 'package.json')).href;
  registerHooks({
    resolve(specifier, context, next) {
      if (PROVIDER_PACKAGES.includes(specifier)) throw new Error(`${specifier} is not available to applications`);
      const bare = !/^(?:[./]|[a-z]+:)/.test(specifier);
      return next(specifier, bare && context.parentURL?.startsWith(HARNESS) ? { ...context, parentURL } : context);
    },
  });
  return (...parts) => join(resolve(workspace), ...parts);
}

/** `doe` and `doe-js` are the same package with its C or its JavaScript runtime. */
async function installProvider(name, { path, doePackage, doeLibrary, dxc }) {
  if (!PROVIDERS.includes(name)) throw new Error(`unknown provider ${name}; use one of ${PROVIDERS.join(', ')}`);
  if (name === 'doe') process.env.DOE_WEBGPU_LIB = resolve(doeLibrary);
  if (name === 'doe-js') process.env.DOE_WEBGPU_RUNTIME = 'js';
  if (name === 'doe-js' && dxc) process.env.DOE_JS_DXC_DLL = resolve(dxc);
  const entry = name === 'dawn' ? path('dawn/node_modules/webgpu/index.js') : join(resolve(doePackage), 'src/index.js');
  const provider = await import(pathToFileURL(entry).href);
  Object.assign(globalThis, provider.globals);
  const navigator = { gpu: provider.create([]), userAgent: 'Node.js' };
  Object.defineProperty(globalThis, 'navigator', { value: navigator, configurable: true });
}

/**
 * The path of the GPU library this process loaded, then those of the libraries it holds from the
 * same folder, such as Doe's compiler. Throws unless the first is that of `name`, and the only one.
 */
function loadedLibraries(name) {
  process.report.excludeNetwork = true;
  const { sharedObjects } = process.report.getReport();
  const found = sharedObjects.filter(file => Object.values(libraries).some(library => library.test(basename(file))));
  if (found.length !== 1 || !libraries[name].test(basename(found[0])))
    throw new Error(`a process for ${name} loaded ${found.join(', ') || 'no GPU library'}`);
  const beside = sharedObjects.filter(file => file !== found[0] && dirname(file) === dirname(found[0]));
  return [found[0], ...new Set(beside)];
}

/** A repeatable Math.random, so that every process starts from the same state. */
function seedRandom(seed) {
  const modulus = 2 ** 31 - 1;
  let state = seed;
  Math.random = () => (state = state * 48271 % modulus) / modulus;
}

/** One Float32Array with every value of `arrays` in order. */
function concatenate(arrays) {
  const all = new Float32Array(arrays.reduce((length, array) => length + array.length, 0));
  let at = 0;
  for (const array of arrays) {
    all.set(array, at);
    at += array.length;
  }
  return all;
}

export { PROVIDERS, concatenate, installProvider, loadedLibraries, seedRandom, useWorkspace };
