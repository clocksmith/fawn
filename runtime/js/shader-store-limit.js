// Keeps the shader cache on disk within its size, by the rules of the C runtime (backends/vulkan/src/cache_trim.h): only files
// with the name of an entry and the first bytes of one are counted and removed, those that were not used for longest first.
import { Buffer } from 'node:buffer';
import { closeSync, constants, lstatSync, openSync, opendirSync, readSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers';

const MIB = 1024 * 1024;
const LIMITS = Object.freeze({ limit: 64 * MIB, target: 48 * MIB });
const BLOCK_BYTES = 4096; // a file takes whole blocks on the disk
const LEFTOVER_MS = 60 * 60 * 1000;
const DELAY_MS = 1000;
const SLICE_MS = 1;
const PAUSE_MS = 10;

const PREFIX = 'doe-shader-2-';
const ENTRY = new RegExp(`^${PREFIX}[0-9a-f]{64}\\.bin(\\.tmp\\.[0-9]+\\.[0-9]+)?$`);
/** What every entry has after its digest, except the two older sorts of the C runtime. */
const MARK = Buffer.from('doe-cache-entry1', 'latin1');
const MARK_OFFSET = 32;
// The numbers of runtime/c/shader/src/artifact_internal.h.
const C_ARTIFACT = Object.freeze({ magic: 0x53434f44, offset: 64 });
const C_HLSL_ARTIFACT = Object.freeze({ magic: 0x50484f44, offset: 32 });
const START_BYTES = 68;

const bytesOnDisk = size => Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;

/** Whether an entry of at least that length has the mark. */
const isMarked = bytes => bytes.subarray(MARK_OFFSET, MARK_OFFSET + MARK.length).equals(MARK);

/** Whether one of the two runtimes wrote a file that starts with these bytes. */
function isOurs(start) {
  if (start.length < START_BYTES) return false;
  return isMarked(start) || [C_ARTIFACT, C_HLSL_ARTIFACT].some(({ magic, offset }) => start.readUInt32LE(offset) === magic);
}

function stateOf(path) {
  const state = lstatSync(path, { throwIfNoEntry: false });
  return state?.isFile() ? { size: state.size, modified: state.mtimeMs } : null;
}

function readStart(path) {
  const start = Buffer.alloc(START_BYTES);
  // Windows has no such flag, and no such links without special rights.
  const file = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    return start.subarray(0, readSync(file, start, 0, START_BYTES, 0));
  } finally {
    closeSync(file);
  }
}

/** Remove a file if it is still the one that was found, and ours. */
function remove(path, found, { isLeftover = false } = {}) {
  try {
    const now = stateOf(path);
    if (now === null || now.size !== found.size || now.modified !== found.modified) return false;
    // A process that ended before its first write left an empty file.
    if (!(isLeftover && now.size === 0) && !isOurs(readStart(path))) return false;
    unlinkSync(path);
    return true;
  } catch {
    return false; // in use or not ours to remove: it stays
  }
}

/** One step for each file, so that the caller can stop between two of them. */
function* trimFolder(directory, { limit, target } = LIMITS) {
  const now = Date.now(), found = [];
  let bytes = 0;
  const folder = opendirSync(directory);
  try {
    for (let file = folder.readSync(); file !== null; file = folder.readSync()) {
      yield;
      const name = ENTRY.exec(file.name);
      const path = join(directory, file.name), state = name && stateOf(path);
      if (!state) continue;
      if (name[1] === undefined) {
        bytes += bytesOnDisk(state.size);
        found.push({ path, state });
      } else if (now - state.modified > LEFTOVER_MS) {
        remove(path, state, { isLeftover: true });
      }
    }
  } finally {
    folder.closeSync();
  }
  if (bytes <= limit) return;
  found.sort((a, b) => a.state.modified - b.state.modified);
  for (const { path, state } of found) {
    if (bytes <= target) return;
    if (remove(path, state)) bytes -= bytesOnDisk(state.size);
    yield;
  }
}

/**
 * Limit the folder in a moment, a little at a time, and call `done` afterwards. Keeps no program running: one that ends
 * before that leaves it to the next.
 */
function limitLater(directory, done) {
  const steps = trimFolder(directory);
  const goOn = () => {
    const end = performance.now() + SLICE_MS;
    let isDone = false;
    try {
      while (!isDone && performance.now() < end) isDone = steps.next().done;
    } catch {
      isDone = true; // the folder cannot be read
    }
    if (isDone) done();
    else setTimeout(goOn, PAUSE_MS).unref();
  };
  setTimeout(goOn, DELAY_MS).unref();
}

export { C_ARTIFACT, C_HLSL_ARTIFACT, MARK, MARK_OFFSET, PREFIX, isMarked, limitLater, trimFolder };
