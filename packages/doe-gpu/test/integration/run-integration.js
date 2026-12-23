#!/usr/bin/env node
// Run the package's integration entrypoints for one JavaScript host.

import { INTEGRATION_HOSTS, discoverEntrypoints, runEntrypoint } from '../lib/integration-entrypoints.js';

function parseArgs(argv) {
  const options = { runtime: 'node', list: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--list') {
      options.list = true;
      continue;
    }
    if (arg === '--runtime') {
      const value = argv[index + 1];
      if (!value) throw new Error('--runtime requires a value');
      options.runtime = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  if (!INTEGRATION_HOSTS.includes(options.runtime)) {
    throw new Error(`Unsupported runtime: ${options.runtime}`);
  }
  return options;
}

function writeBlock(stream, text) {
  if (text) stream.write(text.endsWith('\n') ? text : `${text}\n`);
}

async function main() {
  const { runtime, list } = parseArgs(process.argv.slice(2));
  const entrypoints = await discoverEntrypoints([runtime]);
  if (entrypoints.length === 0) throw new Error(`No integration entrypoints found for runtime ${runtime}`);
  if (list) {
    for (const fileName of entrypoints) process.stdout.write(`${fileName}\n`);
    return;
  }
  for (const fileName of entrypoints) {
    process.stdout.write(`\n=== ${runtime} integration: ${fileName} ===\n`);
    const result = await runEntrypoint(runtime, fileName);
    writeBlock(process.stdout, result.stdout);
    writeBlock(process.stderr, result.stderr);
    if (result.code !== 0) {
      process.exitCode = 1;
      process.stderr.write(`FAIL: ${fileName} exited with code ${result.code}${result.signal ? ` (${result.signal})` : ''}\n`);
    }
  }
}

main().catch((error) => {
  process.stderr.write(`Fatal: ${error.message}\n`);
  process.exit(1);
});
