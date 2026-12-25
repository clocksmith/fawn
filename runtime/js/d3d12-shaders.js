// Shader code and the native signatures that go with it. All are kept, because pipelines often share them.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { NativeJobs } from './native-jobs.js';
import { ShaderCache } from './native-shader-cache.js';
import { generateHLSL } from './wgsl.js';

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
  constructor(native, queue) {
    this.native = native;
    this.device = queue.device;
    this.jobs = new NativeJobs(native, queue);
    this.code = new ShaderCache(native); // by profile and HLSL
    this.roots = new Map(); // by the words that describe them
    this.commands = new Map();
  }

  /** The compiled code of each { stage, options }. */
  get(requests) { return requests.map(({ stage, options }) => this.finish(this.translate(stage, options))); }

  /** The same, with DXC on other threads. `use` takes the code at once, because the cache may drop it afterwards. */
  async getLater(requests, use) {
    const texts = requests.map(({ stage, options }) => this.translate(stage, options));
    await Promise.all(texts.map((text) => (this.code.get(text.key) ? null
      : this.jobs.wait(text.key, () => this.native.compile_later(...this.compilerInput(text))))));
    return use(texts.map((text) => this.finish(text)));
  }

  translate(stage, options) {
    const text = generateHLSL(stage.module, stage, options);
    return { ...text, key: `${text.targetProfile} ${text.entryPoint}\n${text.hlsl}` };
  }

  finish(text) {
    return { handle: this.source(text), readsCount: text.hlsl.includes(HIDDEN.readsCount), readsFirst: text.hlsl.includes(HIDDEN.readsFirst) };
  }

  /** The DXIL of one HLSL text. */
  source(text) {
    const known = this.code.get(text.key);
    if (known) return known;
    const job = this.jobs.take(text.key);
    const handle = job ? this.native.compiled(job) : this.native.compile(...this.compilerInput(text));
    if (!handle) throw this.failure();
    return this.code.add(text.key, handle);
  }

  compilerInput({ hlsl, entryPoint, targetProfile, needs16BitTypes = false }) {
    const source = encoder.encode(hlsl);
    // Signature packing exists only in graphics stages.
    const options = zeroTerminated(['-E', entryPoint, '-T', targetProfile, ...OPTIONS,
      ...(needs16BitTypes ? ['-enable-16bit-types'] : []), ...(targetProfile.startsWith('cs') ? [] : ['-pack-prefix-stable'])]);
    return [source, source.length, options, options.length];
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
