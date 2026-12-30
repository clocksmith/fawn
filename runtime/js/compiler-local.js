// The WGSL compiler as the frontend and the drivers call it. This one is the compiler of this process, called directly.
// compiler-worker.js has the same functions for a compiler that runs in a thread of its own, and generateHLSL() too. Here
// each driver imports its own generator, so that a process loads no other.
//
// Modules of one compiler mean nothing to another, so whoever keeps a module keeps its compiler with it.
import { WGSLError } from './wgsl-error.js';
import { createWGSLModule, reflectWGSL } from './wgsl-module.js';

const LOCAL_COMPILER = Object.freeze({
  createModule: createWGSLModule,
  reflect: reflectWGSL,
  /** Whether an error is about the shader. Any other is a bug or a failure of the compiler. */
  isShaderError: error => error instanceof WGSLError,
});

export { LOCAL_COMPILER };
