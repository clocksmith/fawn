// Sorts the failures of a suite run into known ones, each with a written reason, and new ones.
import { readFileSync } from 'node:fs';

// The suite's own mistakes are one list for both runtimes. The other holds what a driver or a host causes.
const SUITE_LIST = new URL('../../c/integration/cts/outdated.json', import.meta.url);
const RUNTIME_LIST = new URL('cts-expected.json', import.meta.url);
const BYTES_PER_WORD = 4;

/** Whether a group's `when` holds for this run. A group without one always applies. */
const CONDITIONS = Object.freeze({
  'software-vulkan': ({ backend, adapterType }) => backend === 'vulkan' && adapterType === 'software',
  'node': ({ host }) => host === 'node',
  'bun': ({ host }) => host === 'bun',
  'storage-binding-below-largest-dispatch': ({ limits }) => {
    const { maxComputeWorkgroupSizeX: x, maxComputeWorkgroupSizeY: y, maxComputeWorkgroupSizeZ: z } = limits;
    const largest = BYTES_PER_WORD * limits.maxComputeWorkgroupsPerDimension * Math.max(x, y, z);
    return limits.maxStorageBufferBindingSize < largest;
  },
  // An earlier case left the process changed, so only a pass in a fresh process clears the runtime.
  'passes-alone': async ({ passesAlone }, name) => passesAlone(name),
});

function readGroups(url, revision) {
  const { suiteRevision, groups } = JSON.parse(readFileSync(url, 'utf8'));
  if (suiteRevision !== revision) {
    throw new Error(`${url.pathname} was judged on suite ${suiteRevision}, not ${revision}`);
  }
  for (const { when } of groups) {
    if (when !== undefined && !Object.hasOwn(CONDITIONS, when)) {
      throw new Error(`${url.pathname}: unknown condition "${when}"`);
    }
  }
  return groups;
}

/**
 * Match failed case names against both lists. `run` is `{ host, backend, adapterType, limits, passesAlone }`.
 * Returns the cases where the suite is wrong, the other expected ones, and the unexpected ones.
 */
async function sortFailures(names, run, revision) {
  const sorted = { suiteIsWrong: [], expected: [], unexpected: [] };
  const lists = [['suiteIsWrong', readGroups(SUITE_LIST, revision)], ['expected', readGroups(RUNTIME_LIST, revision)]];
  for (const name of names) {
    let verdict = 'unexpected';
    for (const [list, groups] of lists) {
      for (const { when, cases } of groups) {
        if (cases.includes(name) && (when === undefined || await CONDITIONS[when](run, name))) verdict = list;
      }
    }
    sorted[verdict].push(name);
  }
  return sorted;
}

export { sortFailures };
