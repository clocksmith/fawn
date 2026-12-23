// Shader code and the native signatures that go with it. All are kept, because pipelines often share them.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { generateHLSL } from './wgsl.js';

const SHADER_CACHE_LIMIT = 128;
// Generated code may put a comparison in two pairs of parentheses, which is a warning and so an error here.
const OPTIONS = Object.freeze(['-HV', '2021', '-Ges', '-WX', '-Wno-parentheses-equality', '-Gis', '-O3']);
// The generator declares a hidden constant only when the shader reads it.
const HIDDEN = Object.freeze({ readsCount: 'register(b0, space7)', readsFirst: 'register(b1, space7)' });
const ARGUMENT = Object.freeze({ draw: 0, 'draw-indexed': 1, dispatch: 2, constants: 5 });
const ARGUMENT_BYTES = Object.freeze({ draw: 16, 'draw-indexed': 20, dispatch: 12 });
const encoder = new TextEncoder();

/** Text arguments as DXC takes them, each ending in a zero byte. */
const zeroTerminated = (words) => encoder.encode(words.map((word) => `${word}\0`).join(''));

class D3D12Shaders {
  constructor(native, device) {
    this.native = native;
    this.device = device;
    this.code = new Map(); // by profile and HLSL
    this.roots = new Map(); // by the words that describe them
    this.commands = new Map();
  }

  get(stage, options) {
    return this.translated(generateHLSL(stage.module, stage, options));
  }

  translated({ hlsl, entryPoint, targetProfile, needs16BitTypes = false }) {
    return { handle: this.source(hlsl, entryPoint, targetProfile, needs16BitTypes), readsCount: hlsl.includes(HIDDEN.readsCount),
      readsFirst: hlsl.includes(HIDDEN.readsFirst) };
  }

  /** The DXIL of one HLSL text. */
  source(hlsl, entryPoint, profile, needs16BitTypes) {
    const key = `${profile} ${entryPoint}\n${hlsl}`, known = this.code.get(key);
    if (known) return known;
    const text = encoder.encode(hlsl);
    // Signature packing exists only in graphics stages.
    const options = zeroTerminated(['-E', entryPoint, '-T', profile, ...OPTIONS,
      ...(needs16BitTypes ? ['-enable-16bit-types'] : []), ...(profile.startsWith('cs') ? [] : ['-pack-prefix-stable'])]);
    const handle = this.native.compile(text, text.length, options, options.length);
    if (!handle) throw this.failure();
    if (this.code.size >= SHADER_CACHE_LIMIT) { // pipelines hold no reference to their code
      const [oldest, code] = this.code.entries().next().value;
      this.code.delete(oldest);
      this.native.release(code);
    }
    this.code.set(key, handle);
    return handle;
  }

  failure() { return new DriverError(DRIVER_ERROR.INTERNAL, this.native.error()); }

  root(words) { return this.keep(this.roots, words.join(), () => this.native.root_signature(this.device, words, words.length)); }

  /** What an indirect command does. With `layout`, the arguments start with `count` hidden constants for `parameter`. */
  command(kind, layout = null, parameter = 0, count = 0) {
    const root = layout?.root ?? 0;
    const words = Uint32Array.of(ARGUMENT_BYTES[kind] + count * 4, root,
      ...(count ? [ARGUMENT.constants, parameter, 0, count] : []), ARGUMENT[kind]);
    return this.keep(this.commands, words.join(), () => this.native.command_signature(this.device, words, words.length));
  }

  keep(cache, key, create) {
    let handle = cache.get(key);
    if (!handle) {
      handle = create();
      if (!handle) throw this.failure();
      cache.set(key, handle);
    }
    return handle;
  }
}

export { D3D12Shaders };
