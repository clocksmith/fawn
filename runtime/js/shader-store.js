// The shader cache on disk: results of the WGSL compiler, found by what they were made from.
//
// It shares the folder, the names of the files and the size limit with the C runtime (runtime/c/native/README.md), but neither
// reads the other's entries. Whatever goes wrong here means that a shader is compiled again, and nothing else.
import { Buffer } from 'node:buffer';
import { createHash, randomInt } from 'node:crypto';
import fs, { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers';
import { deserialize, serialize } from 'node:v8';
import { compilerIdentity } from './shader-store-identity.js';
import { MARK, MARK_OFFSET, PREFIX, isMarked, limitLater } from './shader-store-limit.js';

const FOLDER = 'c_shader_translation_cache_v1';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const WRITE_DELAY_MS = 1000; // by then a program that starts has made most of its pipelines
const DIRECTORY_MODE = 0o700;
const LIMIT_SHARE = '04'; // keys are digests, so one in 64 is below this
const MAX_U32 = 0xffffffff;

// An entry: the SHA-256 of all that follows, the mark, the key, the value. The C runtime starts its files in the same way.
const KEY_OFFSET = 48;
const VALUE_OFFSET = 80;

const sha256 = data => createHash('sha256').update(data);

function encode(key, value) {
  const data = serialize(value);
  const bytes = Buffer.alloc(VALUE_OFFSET + data.length);
  MARK.copy(bytes, MARK_OFFSET);
  bytes.write(key, KEY_OFFSET, 'hex');
  data.copy(bytes, VALUE_OFFSET);
  sha256(bytes.subarray(MARK_OFFSET)).digest().copy(bytes);
  return bytes;
}

/** The value, or null for anything that encode() did not write under this key. */
function decode(key, bytes) {
  if (bytes.length <= VALUE_OFFSET || !isMarked(bytes)) return null;
  if (bytes.toString('hex', KEY_OFFSET, VALUE_OFFSET) !== key) return null;
  if (!sha256(bytes.subarray(MARK_OFFSET)).digest().equals(bytes.subarray(0, MARK_OFFSET))) return null;
  return deserialize(bytes.subarray(VALUE_OFFSET));
}

function discard(path) {
  try {
    unlinkSync(path);
  } catch { /* it was never there, or cannot be removed */ }
}

/** The oldest files are the first to go, so one that is used gets today's date, at most once a day. */
function renewDate(path) {
  try {
    const now = Date.now();
    if (now - statSync(path).mtimeMs >= DAY_MS) utimesSync(path, now / 1000, now / 1000);
  } catch { /* a folder that can only be read */ }
}

class ShaderStore {
  #directory;
  #identity;
  #live = new Map(); // key -> WeakRef of the entry, so that equal shaders share one
  #collected = new FinalizationRegistry(key => {
    if (this.#live.get(key)?.deref() === undefined) this.#live.delete(key);
  });
  #waiting = new Set();
  #writing = null; // the entry that #writeAll() is at
  #number = randomInt(MAX_U32); // Temporary names must not advance the application's random sequence.
  #isWriting = false;
  #onExit = () => this.#writeRest();
  #isLimiting = false;
  #hasFolder = false;
  #hasFailed = false;

  constructor(directory, identity) {
    this.#directory = directory;
    // Another engine may write the same value in another form.
    this.#identity = JSON.stringify([identity, process.versions, process.arch]);
  }

  /**
   * What is known about the result that `texts` lead to: { key, value }, with a `value` of null when nothing is. `kind`
   * names the sort of result. To store one, set `value` and call save().
   */
  entry(kind, texts) {
    const key = sha256(this.#identity).update(JSON.stringify([kind, ...texts])).digest('hex');
    const known = this.#live.get(key)?.deref();
    if (known) return known;
    const entry = { key, value: this.#read(key) };
    this.#live.set(key, new WeakRef(entry));
    this.#collected.register(entry, key);
    return entry;
  }

  /** Write an entry in a moment, as it is then, or when the program ends. Several calls until then write it once. */
  save(entry) {
    if (this.#hasFailed) return;
    this.#waiting.add(entry);
    if (this.#isWriting) return;
    this.#isWriting = true;
    process.on('exit', this.#onExit);
    setTimeout(() => this.#writeAll(), WRITE_DELAY_MS).unref();
  }

  #path(key) { return join(this.#directory, `${PREFIX}${key}.bin`); }

  #read(key) {
    const path = this.#path(key);
    let value = null;
    try {
      value = decode(key, readFileSync(path));
    } catch { /* not there, or not readable */ }
    if (value !== null) renewDate(path);
    return value;
  }

  // One at a time, so that pipelines which compile on the same threads hardly wait for it.
  async #writeAll() {
    for (const entry of this.#waiting) {
      this.#waiting.delete(entry); // it comes back when it changes meanwhile
      this.#writing = entry;
      if (!this.#hasFailed) await this.#write(entry);
    }
    this.#writing = null;
    this.#isWriting = false;
    process.off('exit', this.#onExit); // Node warns about too many listeners, and most of them belong to the program
  }

  /** The bytes and the names for one entry. No other store uses the same temporary name. */
  #prepare({ key, value }) {
    const path = this.#path(key);
    return { bytes: encode(key, value), path, temporary: `${path}.tmp.${process.pid}.${this.#number}` };
  }

  async #write(entry) {
    const { bytes, path, temporary } = this.#prepare(entry);
    if (bytes.length > MAX_ENTRY_BYTES) return;
    const { mkdir, rename, writeFile } = fs.promises; // loaded at its first use, so not when all entries are there
    try {
      if (!this.#hasFolder) await mkdir(this.#directory, { recursive: true, mode: DIRECTORY_MODE });
      this.#hasFolder = true;
      await writeFile(temporary, bytes, { flag: 'wx' });
    } catch {
      this.#hasFailed = true; // no right to write or no space: this process stops trying
      discard(temporary);
      return;
    }
    try {
      await rename(temporary, path);
    } catch {
      discard(temporary); // on Windows, while another process reads the old one
      return;
    }
    if (entry.key < LIMIT_SHARE) this.#limit();
  }

  // Many programs call process.exit() as soon as they have their result. Then nothing asynchronous happens any more.
  #writeRest() {
    if (this.#hasFailed) return;
    for (const entry of [this.#writing, ...this.#waiting]) if (entry) this.#writeNow(entry);
  }

  #writeNow(entry) {
    const { bytes, path, temporary } = this.#prepare(entry);
    if (bytes.length > MAX_ENTRY_BYTES) return;
    discard(temporary); // what #write() had begun; if its thread only opens the file later, the clean-up removes that
    try {
      mkdirSync(this.#directory, { recursive: true, mode: DIRECTORY_MODE });
      writeFileSync(temporary, bytes, { flag: 'wx' });
      renameSync(temporary, path);
    } catch {
      discard(temporary);
    }
  }

  #limit() {
    if (this.#isLimiting) return;
    this.#isLimiting = true;
    limitLater(this.#directory, () => { this.#isLimiting = false; });
  }
}

/** Where the C runtime keeps its entries too, or null when there is no such place or the cache is switched off. */
function storeDirectory({ DOE_SHADER_CACHE_DIR: chosen, HOME, LOCALAPPDATA }) {
  if (chosen !== undefined) return chosen === '' ? null : resolve(chosen);
  const place = process.platform === 'win32' ? LOCALAPPDATA && [LOCALAPPDATA, 'doe'] : HOME && [HOME, '.cache', 'doe'];
  return place ? resolve(...place, FOLDER) : null;
}

/** Deno asks on the terminal for a permission that the program was not started with. A cache is not worth a question. */
function isAllowed(directory) {
  const permissions = globalThis.Deno?.permissions;
  return !permissions ||
    ['read', 'write'].every(name => permissions.querySync({ name, path: directory }).state === 'granted');
}

const stores = new Map();

/** The store of this process for the folder that the environment names, or null without a cache. */
function openShaderStore() {
  const directory = storeDirectory(process.env);
  if (directory === null || !isAllowed(directory)) return null;
  const identity = compilerIdentity();
  if (identity === null) return null;
  if (!stores.has(directory)) stores.set(directory, new ShaderStore(directory, identity));
  return stores.get(directory);
}

export { ShaderStore, openShaderStore, storeDirectory };
