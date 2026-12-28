#!/usr/bin/env node
// Reject tracked files that expose developer home-directory paths.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const POSIX_ROOT = '/';

const PRIVATE_HOME_PATTERNS = [
  [
    'macOS user home',
    new RegExp(`${POSIX_ROOT}Users/(?!(?:<user>|runner|Shared)(?=/|[\\s"'\`,:}\\]]|$))[^/\\s"'\`]+`),
  ],
  [
    'Linux user home',
    new RegExp(`${POSIX_ROOT}home/(?!(?:user|runner|x|web_user|chrome)(?=/|[\\s"'\`,:}\\]]|$))[^/\\s"'\`]+`),
  ],
  [
    'Windows user home',
    /[A-Za-z]:\\Users\\(?!<user>(?:\\|$)|runner(?:\\|$)|Public(?:\\|$))[^\\\s"'`]+/,
  ],
];

// These exact files are byte-bound evidence. Rewriting embedded machine paths
// would invalidate their recorded identities; neighboring and future evidence
// remains in the scan.
const IMMUTABLE_RAW_EVIDENCE_FILES = new Set([
  'bench/out/browser-promotion/20260724T204526Z/browser_gate.json',
  'browser/chromium/artifacts/20260724T204526Z/dawn-vs-doe.browser-layered.superset.diagnostic.json',
  'browser/chromium/artifacts/20260724T204526Z/dawn-vs-doe.browser-layered.superset.summary.json',
  'browser/chromium/artifacts/20260724T204526Z/dawn-vs-doe.browser.playwright-smoke.diagnostic.json',
  'reports/maintenance/20261011-intel-vulkan-projection/cohort.json',
  'reports/maintenance/20261011-intel-vulkan-projection/dawn.json',
  'reports/maintenance/20261011-intel-vulkan-projection/doe.json',
  'reports/maintenance/20261011-intel-vulkan-projection/manifest.json',
  'reports/maintenance/20261011-intel-vulkan-projection/matrix.json',
]);

const PUBLIC_CORPUS_PREFIXES = ['pipeline/dawn-research/data/'];
const MAX_GIT_BUFFER = 64 * 1024 * 1024;

function runGit(args, cwd) {
  return execFileSync('git', args, { cwd, maxBuffer: MAX_GIT_BUFFER });
}

export function listTrackedFiles(cwd) {
  const raw = runGit(['ls-files', '-z'], cwd).toString('utf8');
  return raw
    .split('\0')
    .filter(Boolean)
    .filter((posixPath) =>
      !IMMUTABLE_RAW_EVIDENCE_FILES.has(posixPath) &&
      !PUBLIC_CORPUS_PREFIXES.some((prefix) => posixPath.startsWith(prefix)),
    );
}

export function scanFile(repoRoot, relPosix) {
  const fullPath = resolve(repoRoot, relPosix);
  let stats;
  try {
    stats = statSync(fullPath);
  } catch {
    return [];
  }
  if (!stats.isFile()) return [];
  const payload = readFileSync(fullPath);
  if (payload.includes(0)) return [];

  const findings = [];
  const lines = payload.toString('utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const [label, pattern] of PRIVATE_HOME_PATTERNS) {
      if (pattern.test(line)) {
        findings.push({ path: relPosix, line: i + 1, label });
      }
    }
  }
  return findings;
}

export function scanAddedLines(repoRoot, baseRef, files) {
  // Resolve first, even for an empty diff; missing/zero bases must not pass.
  const base = runGit(
    ['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`],
    repoRoot,
  ).toString('utf8').trim();
  const changed = runGit(
    ['diff', '--name-only', '--no-renames', '--diff-filter=AM', '-z', base, 'HEAD', '--'],
    repoRoot,
  ).toString('utf8');
  const changedSet = new Set(changed.split('\0').filter(Boolean));
  const findings = [];

  for (const relPosix of files) {
    if (!changedSet.has(relPosix)) continue;
    const diff = runGit(
      ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', base, 'HEAD', '--', relPosix],
      repoRoot,
    ).toString('utf8');
    let lineNumber = null;
    for (const line of diff.split(/\r?\n/)) {
      const hunk = /^@@ -[0-9]+(?:,[0-9]+)? \+([0-9]+)(?:,[0-9]+)? @@/.exec(line);
      if (hunk) {
        lineNumber = Number.parseInt(hunk[1], 10);
      } else if (lineNumber !== null && line.startsWith('+')) {
        const added = line.slice(1);
        for (const [label, pattern] of PRIVATE_HOME_PATTERNS) {
          if (pattern.test(added)) {
            findings.push({ path: relPosix, line: lineNumber, label });
          }
        }
        lineNumber += 1;
      } else if (lineNumber !== null && line.startsWith(' ')) {
        lineNumber += 1;
      }
    }
  }
  return findings;
}

function parseArgs(argv) {
  let baseRef = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--base-ref') {
      if (i + 1 >= argv.length) throw new Error('missing value for --base-ref');
      baseRef = argv[++i];
    } else if (arg.startsWith('--base-ref=')) {
      baseRef = arg.slice('--base-ref='.length);
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: check-publication-hygiene.mjs [--base-ref <commit>]');
      process.exit(0);
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }
  return { baseRef };
}

export function main(argv = process.argv.slice(2), cwd = process.cwd()) {
  let baseRef;
  try {
    ({ baseRef } = parseArgs(argv));
  } catch (error) {
    console.error(`publication hygiene argument error: ${error.message}`);
    return 2;
  }

  let repoRoot;
  let files;
  let findings;
  try {
    // git ls-files lists only the current folder; the check covers the repository.
    repoRoot = runGit(['rev-parse', '--show-toplevel'], cwd).toString('utf8').trim();
    files = listTrackedFiles(repoRoot);
    if (files.length === 0) {
      console.error('publication hygiene found no tracked files to scan');
      return 1;
    }
    findings = baseRef !== null
      ? scanAddedLines(repoRoot, baseRef, files)
      : files.flatMap((relPosix) => scanFile(repoRoot, relPosix));
  } catch (error) {
    console.error(`publication hygiene could not inspect Git history: ${error.message}`);
    return 1;
  }

  if (findings.length > 0) {
    for (const finding of findings) {
      console.log(`${finding.path}:${finding.line}: ${finding.label}`);
    }
    console.log(`publication hygiene failed: ${findings.length} private path(s)`);
    return 1;
  }

  const scope = baseRef !== null ? 'added lines' : `${files.length} tracked files`;
  console.log(`publication hygiene passed: ${scope} scanned`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
