// Which version of the WGSL compiler this process runs, as a digest of its source files.
//
// The digest is of the files as they are now, but the process runs what it loaded earlier. So there is no identity when one
// of them may have changed in between: results of the old code must never be stored under the name of the new one.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OWN_NAME = 'shader-store-identity.js';
const SOURCES = /^(?:wgsl|shader-store)(?:-[a-z0-9-]+)?\.js$/; // tests have another dot
const MARGIN_MS = 10_000; // for file systems with coarse dates or a clock of their own

/** Tells a folder from another one that took its place, whose files can all be old. */
function placeOf(directory) {
  const { dev, ino } = statSync(directory, { bigint: true });
  return `${dev}/${ino}`;
}

/** Null when this file is part of a bundle: its folder then says nothing about the code that runs. */
function lookAround() {
  try {
    const path = fileURLToPath(import.meta.url), directory = dirname(path);
    if (basename(path) !== OWN_NAME) return null;
    // Asked now and not later, because uptime() does not count the time a computer sleeps. In a worker Node counts from the
    // start of the process and Bun from that of the worker. Either will do: a worker loads its files after its own start.
    return { directory, place: placeOf(directory), startedAt: Date.now() - process.uptime() * 1000 };
  } catch {
    return null;
  }
}
const loaded = lookAround();

/** The digest, or null when the files may not be what this process loaded. */
function readIdentity({ directory, place, startedAt }) {
  const names = readdirSync(directory).filter(name => SOURCES.test(name)).sort();
  const digest = createHash('sha256');
  for (const name of names) {
    const source = readFileSync(join(directory, name));
    digest.update(`${name}\0${source.length}\0`).update(source);
  }
  // The dates come after the contents: the other way round, a change between the two would go unseen. No program sets this
  // date by hand, as installers do with the date of the last modification.
  const isUnchanged = names.every(name => statSync(join(directory, name)).ctimeMs < startedAt - MARGIN_MS);
  return isUnchanged && placeOf(directory) === place ? digest.digest('hex') : null;
}

let identity;

/** The identity of the compiler in this process, or null when it cannot be known. Read once. */
function compilerIdentity() {
  if (identity === undefined) {
    try {
      identity = loaded && readIdentity(loaded);
    } catch {
      identity = null;
    }
  }
  return identity;
}

export { MARGIN_MS, SOURCES, compilerIdentity, placeOf, readIdentity };
