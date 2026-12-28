#!/usr/bin/env node
// Reject ignored files newly staged or introduced since --base-ref.
//
// Explicit paths may be checked instead. Git owns ignore/negation semantics;
// retained historical debt is not an exemption for new additions. CI compares
// its event base with HEAD, while ordinary local invocation checks the index.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function detectRepoRoot(cwd = process.cwd()) {
  const proc = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    encoding: 'utf8',
  });
  if (!proc.error && proc.status === 0 && proc.stdout.trim()) {
    return proc.stdout.trim();
  }
  return SCRIPT_REPO_ROOT;
}

function splitNullSeparated(buffer) {
  if (!buffer || buffer.length === 0) return [];
  const items = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0) {
      if (i > start) {
        items.push(buffer.subarray(start, i).toString('utf8'));
      }
      start = i + 1;
    }
  }
  if (start < buffer.length) {
    items.push(buffer.subarray(start).toString('utf8'));
  }
  return items;
}

export function addedPaths(baseRef, repoRoot = detectRepoRoot()) {
  const selection = baseRef !== null ? [baseRef, 'HEAD'] : ['--cached'];
  const proc = spawnSync(
    'git',
    ['diff', '--name-only', '--diff-filter=A', '--no-renames', '-z', ...selection, '--'],
    { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 },
  );
  if (proc.error) {
    throw new Error(proc.error.message);
  }
  if (proc.status !== 0) {
    const stderr = proc.stderr ? proc.stderr.toString('utf8').trim() : `exit ${proc.status}`;
    throw new Error(stderr);
  }
  return splitNullSeparated(proc.stdout);
}

export function matchesGitignore(paths, repoRoot = detectRepoRoot()) {
  if (!paths || paths.length === 0) return [];
  const input = Buffer.concat(paths.map((p) => Buffer.from(`${p}\0`, 'utf8')));
  const proc = spawnSync(
    'git',
    ['check-ignore', '--no-index', '-z', '--stdin'],
    { cwd: repoRoot, input, maxBuffer: 64 * 1024 * 1024 },
  );
  if (proc.error) {
    throw new Error(proc.error.message);
  }
  if (proc.status !== 0 && proc.status !== 1) {
    const stderr = proc.stderr ? proc.stderr.toString('utf8').trim() : `exit ${proc.status}`;
    throw new Error(stderr);
  }
  return splitNullSeparated(proc.stdout);
}

function parseArgs(argv) {
  let baseRef = null;
  const paths = [];
  let positionalOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!positionalOnly && arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && (arg === '-h' || arg === '--help')) {
      return { help: true, baseRef: null, paths: [] };
    }
    if (!positionalOnly && arg === '--base-ref') {
      if (i + 1 >= argv.length) {
        return { error: 'argument --base-ref: expected one argument' };
      }
      baseRef = argv[++i];
      continue;
    }
    if (!positionalOnly && arg.startsWith('--base-ref=')) {
      baseRef = arg.slice('--base-ref='.length);
      continue;
    }
    if (!positionalOnly && arg.startsWith('-')) {
      return { error: `unrecognized arguments: ${arg}` };
    }
    paths.push(arg);
  }
  if (baseRef !== null && paths.length > 0) {
    return { error: 'choose --base-ref or explicit paths, not both' };
  }
  return { help: false, baseRef, paths };
}

export function main(argv = process.argv.slice(2), cwd = process.cwd()) {
  const parsed = parseArgs(argv);
  if (parsed.help) {
    console.log(
      'usage: check-no-new-tracked-under-gitignore.mjs [--base-ref BASE_REF] [paths ...]\n\n'
      + 'Reject ignored files newly staged or introduced since --base-ref.',
    );
    return 0;
  }
  if (parsed.error) {
    console.error(`error: ${parsed.error}`);
    return 2;
  }
  const repoRoot = detectRepoRoot(cwd);
  let matched;
  try {
    const paths = parsed.paths.length > 0 ? parsed.paths : addedPaths(parsed.baseRef, repoRoot);
    matched = matchesGitignore(paths, repoRoot);
  } catch (err) {
    console.error(`ignore-policy check failed: ${String(err.message ?? err).trim()}`);
    return 1;
  }
  if (matched.length === 0) {
    return 0;
  }
  console.error('ERROR: refusing to add files that match a .gitignore pattern.');
  console.error(
    'Remove generated output from the index; legitimate source needs '
    + 'an explicit ignore exception.',
  );
  for (const path of matched) {
    console.error(`  ${path}`);
  }
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
