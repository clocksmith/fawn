#!/usr/bin/env node
// Generate surface-oriented WebGPU reports from canonical axis-based ledgers.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const COMPUTE_CAPABILITY_DOMAINS = new Set([
  'compute',
  'copy',
  'resource',
  'pipeline',
  'queue',
  'query',
  'capability',
  'resource-table',
  'lifecycle',
  'device',
]);

export const HEADLESS_EXCLUDED_DOMAINS = new Set(['surface']);

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function loadJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function loadJsonl(filePath) {
  const rows = [];
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    rows.push(JSON.parse(line));
  }
  return rows;
}

export function inventoryEntriesForSurface(surfaceId, inventory) {
  const entries = inventory.coverage ?? [];
  if (surfaceId === 'doe-compute') {
    return entries.filter((entry) => COMPUTE_CAPABILITY_DOMAINS.has(entry.domain));
  }
  if (surfaceId === 'doe-headless') {
    return entries.filter((entry) => !HEADLESS_EXCLUDED_DOMAINS.has(entry.domain));
  }
  return [...entries];
}

export function summarizeStatus(items, key) {
  const counts = new Map();
  for (const item of items) {
    const value = item[key] ?? 'unknown';
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const sorted = {};
  for (const k of [...counts.keys()].sort()) {
    sorted[k] = counts.get(k);
  }
  return sorted;
}

export function summarizeSpecIndex(rows, backend) {
  const counts = new Map();
  for (const row of rows) {
    if (row.kind === 'header') continue;
    const cell = row[backend];
    const impl = cell && typeof cell === 'object' && !Array.isArray(cell)
      ? (cell.impl ?? 'unreviewed')
      : 'unreviewed';
    counts.set(impl, (counts.get(impl) ?? 0) + 1);
  }
  const sorted = {};
  for (const k of [...counts.keys()].sort()) {
    sorted[k] = counts.get(k);
  }
  return sorted;
}

function utcIsoNow() {
  return new Date().toISOString().replace(/Z$/, '+00:00');
}

export function buildComputeReport(core, inventory, specRows, generatedAt = utcIsoNow()) {
  const relevantInventory = inventoryEntriesForSurface('doe-compute', inventory);
  return {
    schemaVersion: 1,
    reportKind: 'webgpu-surface-report',
    surfaceId: 'doe-compute',
    generatedAt,
    derivedFrom: {
      commandCoverage: 'config/webgpu-command-coverage-core.json',
      capabilityInventory: 'config/webgpu-capability-inventory.json',
      specIndex: 'config/webgpu-spec-index.jsonl',
    },
    notes: [
      'Surface reports are generated views. Canonical source-of-truth remains axis-based.',
      'Compute view is based on the core command surface plus compute-relevant capability inventory domains.',
    ],
    commandCoverage: {
      surfaceId: core.surfaceId ?? null,
      commandCount: core.commandCount ?? null,
      statusSummary: summarizeStatus(core.coverage ?? [], 'status'),
      commands: core.coverage ?? [],
    },
    capabilityInventory: {
      entryCount: relevantInventory.length,
      statusSummary: summarizeStatus(relevantInventory, 'status'),
      entries: relevantInventory,
    },
    specIndexSummary: {
      note: 'The spec index is backend-oriented rather than tier-oriented; these are global implementation counts for native backends.',
      metal: summarizeSpecIndex(specRows, 'metal'),
      vulkan: summarizeSpecIndex(specRows, 'vulkan'),
      d3d12: summarizeSpecIndex(specRows, 'd3d12'),
    },
  };
}

export function buildHeadlessReport(full, inventory, specRows, generatedAt = utcIsoNow()) {
  const relevantInventory = inventoryEntriesForSurface('doe-headless', inventory);
  const fullOnly = (full.fullOnlyCoverage ?? []).filter((entry) => entry.domain !== 'surface');
  const coreCoverage = full.coreCoverage ?? [];
  const totalCount = coreCoverage.length + fullOnly.length;
  return {
    schemaVersion: 1,
    reportKind: 'webgpu-surface-report',
    surfaceId: 'doe-headless',
    generatedAt,
    derivedFrom: {
      commandCoverage: 'config/webgpu-command-coverage-full.json',
      capabilityInventory: 'config/webgpu-capability-inventory.json',
      specIndex: 'config/webgpu-spec-index.jsonl',
    },
    notes: [
      'Headless view is derived from the full command ledger by excluding surface-presentation commands.',
      'Canonical full command coverage remains broader than the current headless-only packaging split.',
    ],
    commandCoverage: {
      sourceSurfaceId: full.surfaceId ?? null,
      derivedCommandCount: totalCount,
      statusSummary: summarizeStatus([...coreCoverage, ...fullOnly], 'status'),
      coreCommands: coreCoverage,
      headlessOnlyCommands: fullOnly,
    },
    capabilityInventory: {
      entryCount: relevantInventory.length,
      statusSummary: summarizeStatus(relevantInventory, 'status'),
      entries: relevantInventory,
    },
    specIndexSummary: {
      note: 'The spec index is backend-oriented rather than tier-oriented; these are global implementation counts for native backends.',
      metal: summarizeSpecIndex(specRows, 'metal'),
      vulkan: summarizeSpecIndex(specRows, 'vulkan'),
      d3d12: summarizeSpecIndex(specRows, 'd3d12'),
    },
  };
}

export function buildChromiumReport(full, inventory, chromium, specRows, generatedAt = utcIsoNow()) {
  const relevantInventory = inventoryEntriesForSurface('doe-headless', inventory);
  const coreCoverage = full.coreCoverage ?? [];
  const fullOnlyCoverage = full.fullOnlyCoverage ?? [];
  return {
    schemaVersion: 1,
    reportKind: 'webgpu-surface-report',
    surfaceId: 'doe-chromium',
    generatedAt,
    derivedFrom: {
      commandCoverage: 'config/webgpu-command-coverage-full.json',
      capabilityInventory: 'config/webgpu-capability-inventory.json',
      integrationOverlay: 'config/webgpu-integration-chromium.json',
      specIndex: 'config/webgpu-spec-index.jsonl',
    },
    notes: [
      "Chromium view is a browser integration overlay on top of Doe's native command and capability surfaces.",
      'Browser-specific constraints come from the wire transport seam and browser-owned media/image paths.',
    ],
    commandCoverage: {
      sourceSurfaceId: full.surfaceId ?? null,
      totalCommandCount: full.totalCommandCount ?? null,
      statusSummary: summarizeStatus([...coreCoverage, ...fullOnlyCoverage], 'status'),
    },
    capabilityInventory: {
      entryCount: relevantInventory.length,
      statusSummary: summarizeStatus(relevantInventory, 'status'),
    },
    integrationOverlay: chromium,
    specIndexSummary: {
      note: 'Browser cells come from the canonical spec index; the Chromium integration overlay records additional wire/browser-specific constraints.',
      browser: summarizeSpecIndex(specRows, 'browser'),
    },
  };
}

function parseArgs(argv) {
  const opts = {
    core: 'config/webgpu-command-coverage-core.json',
    full: 'config/webgpu-command-coverage-full.json',
    inventory: 'config/webgpu-capability-inventory.json',
    chromium: 'config/webgpu-integration-chromium.json',
    specIndex: 'config/webgpu-spec-index.jsonl',
    outDir: 'config/generated',
    help: false,
  };
  const flagMap = new Map([
    ['--core', 'core'],
    ['--full', 'full'],
    ['--inventory', 'inventory'],
    ['--chromium', 'chromium'],
    ['--spec-index', 'specIndex'],
    ['--out-dir', 'outDir'],
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      return opts;
    }
    const eq = arg.indexOf('=');
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const key = flagMap.get(flag);
    if (!key) {
      return { error: `unrecognized argument: ${arg}` };
    }
    if (eq >= 0) {
      opts[key] = arg.slice(eq + 1);
    } else if (i + 1 < argv.length) {
      opts[key] = argv[++i];
    } else {
      return { error: `argument ${flag}: expected one argument` };
    }
  }
  return opts;
}

export function generateSurfaceReports(opts, root = REPO_ROOT) {
  const outDir = resolve(root, opts.outDir);
  mkdirSync(outDir, { recursive: true });

  const core = loadJson(resolve(root, opts.core));
  const full = loadJson(resolve(root, opts.full));
  const inventory = loadJson(resolve(root, opts.inventory));
  const chromium = loadJson(resolve(root, opts.chromium));
  const specRows = loadJsonl(resolve(root, opts.specIndex));

  const reports = {
    'webgpu-surface-compute.json': buildComputeReport(core, inventory, specRows),
    'webgpu-surface-headless.json': buildHeadlessReport(full, inventory, specRows),
    'webgpu-surface-chromium.json': buildChromiumReport(full, inventory, chromium, specRows),
  };

  for (const [name, payload] of Object.entries(reports)) {
    writeFileSync(resolve(outDir, name), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  }
  return reports;
}

export function main(argv = process.argv.slice(2), root = REPO_ROOT) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(
      'usage: generate-webgpu-surface-reports.mjs [--core PATH] [--full PATH] '
      + '[--inventory PATH] [--chromium PATH] [--spec-index PATH] [--out-dir DIR]',
    );
    return 0;
  }
  if (opts.error) {
    console.error(`error: ${opts.error}`);
    return 2;
  }
  generateSurfaceReports(opts, root);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
