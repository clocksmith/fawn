// SPDX-License-Identifier: MIT
// Runs one slice of one CTS suite file through the doe-gpu Node package and appends a JSON
// line per case, so a crash or a timeout costs one case and the parent can resume after it.
'use strict';
const { appendFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const LOG_LIMIT = 1200;
const [compiledCts, packageEntry, resultPath, query, sliceText, sliceCountText, skipText, listOnly] =
  process.argv.slice(2);
const slice = Number(sliceText);
const sliceCount = Number(sliceCountText);
const skip = Number(skipText);
const load = path => require(resolve(compiledCts, path));

const { DefaultTestFileLoader } = load('common/internal/file_loader.js');
const { parseQuery } = load('common/internal/query/parseQuery.js');
const { Logger } = load('common/internal/logging/logger.js');
const { prettyPrintLog } = load('common/internal/logging/log_message.js');
const { Colors } = load('common/util/colors.js');
const { setGPUProvider } = load('common/util/navigator_gpu.js');
const { globalTestConfig } = load('common/framework/test_config.js');
const { setBaseResourcePath } = load('common/framework/resources.js');

const record = value => appendFileSync(resultPath, JSON.stringify(value) + '\n');

// The suite throws for a file whose tests are all still to be written.
async function loadCases() {
  try {
    return [...await new DefaultTestFileLoader().loadCases(parseQuery(query))];
  } catch (error) {
    if (String(error?.message).includes('does not match any cases')) return [];
    throw error;
  }
}

async function adapterLimits(gpu) {
  const { limits } = await gpu.requestAdapter();
  const names = ['maxStorageBufferBindingSize', 'maxComputeWorkgroupsPerDimension',
    'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ'];
  return Object.fromEntries(names.map(name => [name, limits[name]]));
}

async function main() {
  Colors.enabled = false;
  setBaseResourcePath(process.env.DOE_CTS_RESOURCES ?? 'src/resources');
  const cases = await loadCases();
  if (listOnly === 'list') {
    record({ list: query, cases: cases.length });
    return;
  }
  const mine = cases.filter((_, index) => index % sliceCount === slice);
  const provider = await import(pathToFileURL(packageEntry).href);
  const gpu = provider.setupGlobals(globalThis);
  setGPUProvider(() => gpu);
  globalTestConfig.casesBetweenReplacingDevice = 100;
  const logger = new Logger();
  let limits;
  for (let index = skip; index < mine.length; index++) {
    const name = mine[index].query.toString();
    record({ start: index, name });
    const [recorder, result] = logger.record(name);
    await mine[index].run(recorder, []);
    const line = { case: name, status: result.status, ms: Math.round(result.timems) };
    if (result.status !== 'pass' && result.logs) {
      // The suite logs one informational entry per subcase; keep only what explains the status.
      line.log = result.logs.map(entry => prettyPrintLog(entry))
        .filter(text => !text.includes('INFO: subcase ran')).join('\n').slice(0, LOG_LIMIT);
    }
    // Some failures belong to the suite only on an adapter with small limits.
    if (result.status === 'fail') line.limits = limits ??= await adapterLimits(gpu);
    record(line);
    logger.results.delete(name);
  }
  record({ finished: true });
}

main().then(() => process.exit(0), error => {
  record({ fatal: String(error?.stack ?? error).slice(0, LOG_LIMIT) });
  process.exit(1);
});
