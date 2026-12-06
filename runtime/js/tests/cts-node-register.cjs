// Optional transpile-only loader for an unchanged gpuweb/cts checkout which
// has a TypeScript compiler available but lacks the upstream ts-node runner.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const root = process.cwd();
const src = path.join(root, 'src') + path.sep;
if (!fs.existsSync(path.join(src, 'common/runtime/cmdline.ts'))) {
  throw new Error('Run from the root of the selected gpuweb/cts checkout');
}
const fromCTS = Module.createRequire(path.join(root, 'package.json'));
const ts = fromCTS(process.env.CTS_TYPESCRIPT || 'typescript');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (specifier, parent, ...args) {
  if (parent?.filename.startsWith(src) && specifier.startsWith('.') && specifier.endsWith('.js')) {
    const source = path.resolve(path.dirname(parent.filename), specifier.slice(0, -3) + '.ts');
    if (source.startsWith(src) && fs.existsSync(source)) return source;
  }
  return originalResolve.call(this, specifier, parent, ...args);
};
const previous = require.extensions['.ts'];
require.extensions['.ts'] = function (module, filename) {
  if (!filename.startsWith(src)) {
    if (previous) return previous(module, filename);
    throw new Error(`CTS loader received a TypeScript source outside the checkout: ${filename}`);
  }
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  module._compile(outputText, filename);
};
