#!/usr/bin/env node
// Validate Doe public claim/reporting surfaces.
import { documentPath, readDocument } from './document-view.mjs';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const PUBLIC_DOC_RELS = [
  'README.md',
  'packages/README.md',
  'packages/doe-gpu/README.md',
  'docs/internal-tooling.md',
  'docs/public-claim-boundary.md',
  'docs/runtime-surface-boundary.md',
  'docs/backend-evidence-matrix.md',
];

const STALE_ASSET_PATTERNS = [
  'assets/readme/package-claims.svg',
  'assets/readme/ort-claims.svg',
  'assets/readme/this-machine-results.svg',
  'assets/readme/benchmark-claims.json',
  'packages/doe-gpu/assets/package-results.svg',
  './assets/package-results.svg',
];
const STALE_ASSET_POLICY_DOCS = new Set(['docs/public-claim-boundary.md']);

const CLAIM_STATES = new Set(['claim-indexed', 'diagnostic', 'status-only', 'scaffolded']);
const METRIC_DIRECTIONS = new Set(['lower-is-better', 'higher-is-better', 'status-only']);
const REQUIRED_ENTRY_FIELDS = ['id', 'surface', 'backend', 'comparison', 'metricDirection', 'claimState'];
const PERCENT_PATTERN = /(?<![A-Za-z0-9_])[+-]?\d+(?:\.\d+)?%/g;

function readText(path) {
  return readDocument(path);
}

function isBadRepoRelativePath(value) {
  if (isAbsolute(value) || value.startsWith('/') || value.startsWith('\\')) return true;
  return value.split(/[\\/]/).includes('..');
}

export function validateClaimIndex(root, errors) {
  const claimIndexPath = resolve(root, 'reports', 'claim-index.json');
  const data = JSON.parse(readText(claimIndexPath));
  if (data.kind !== 'doe-claim-index') {
    errors.push('reports/claim-index.json kind must be doe-claim-index');
  }

  const entries = data.entries;
  if (!Array.isArray(entries) || entries.length === 0) {
    errors.push('reports/claim-index.json entries must be a non-empty list');
    return;
  }

  const seenIds = new Set();
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    const label = `reports/claim-index.json entries[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${label} must be an object`);
      continue;
    }

    const missing = REQUIRED_ENTRY_FIELDS.filter((field) => !entry[field]).sort();
    if (missing.length > 0) {
      errors.push(`${label} missing required fields: ${missing.join(', ')}`);
    }

    const entryId = entry.id;
    if (seenIds.has(entryId)) {
      errors.push(`${label} duplicate id: ${entryId}`);
    }
    if (typeof entryId === 'string') {
      seenIds.add(entryId);
    }

    const claimState = entry.claimState;
    if (!CLAIM_STATES.has(claimState)) {
      errors.push(`${label} has invalid claimState: ${claimState}`);
    }

    const metricDirection = entry.metricDirection;
    if (!METRIC_DIRECTIONS.has(metricDirection)) {
      errors.push(`${label} has invalid metricDirection: ${metricDirection}`);
    }

    const reportPath = entry.reportPath;
    if ((claimState === 'claim-indexed' || claimState === 'diagnostic') && !reportPath) {
      errors.push(`${label} with claimState=${claimState} must include reportPath`);
    }
    if (typeof reportPath === 'string') {
      if (isBadRepoRelativePath(reportPath)) {
        errors.push(`${label} reportPath must be repo-relative and not traverse parents`);
      }
      if (!reportPath.endsWith('.json')) {
        errors.push(`${label} reportPath must point at a JSON artifact`);
      }
    }

    if (claimState === 'claim-indexed' || claimState === 'diagnostic') {
      if (!entry.comparisonStatus) {
        errors.push(`${label} must include comparisonStatus for measured evidence`);
      }
      if (!entry.claimStatus) {
        errors.push(`${label} must include claimStatus for measured evidence`);
      }
    }

    const claimPath = entry.claimPath;
    if (claimState === 'claim-indexed' && !claimPath) {
      errors.push(`${label} with claimState=claim-indexed must include claimPath`);
    }
    if (typeof claimPath === 'string') {
      if (isBadRepoRelativePath(claimPath)) {
        errors.push(`${label} claimPath must be repo-relative and not traverse parents`);
      }
      if (!claimPath.endsWith('.json')) {
        errors.push(`${label} claimPath must point at a JSON artifact`);
      }
    }
  }
}

export function validatePublicDocs(root, errors) {
  for (const relPosix of PUBLIC_DOC_RELS) {
    const fullPath = resolve(root, relPosix);
    if (!existsSync(documentPath(fullPath))) {
      errors.push(`${relPosix} is missing`);
      continue;
    }
    const text = readText(fullPath);
    const rel = relative(root, fullPath).replace(/\\/g, '/');

    if (!STALE_ASSET_POLICY_DOCS.has(rel)) {
      for (const stale of STALE_ASSET_PATTERNS) {
        if (text.includes(stale)) {
          errors.push(`${rel} references stale claim/report asset: ${stale}`);
        }
      }
    }

    if (rel === 'packages/doe-gpu/README.md') {
      for (const match of text.matchAll(PERCENT_PATTERN)) {
        errors.push(`${rel} hardcodes package benchmark percentage: ${match[0]}`);
      }
    }
  }

  const readme = readText(resolve(root, 'README.md'));
  for (const evidencePath of ['docs/backend-evidence-matrix.md', 'docs/doe-support-matrix.md']) {
    if (!readme.includes(evidencePath.replace(/\.md$/, ".doc.jsonl"))) {
      errors.push(`README.md must reference ${evidencePath}`);
    }
  }
  const backendEvidence = readText(resolve(root, 'docs', 'backend-evidence-matrix.md'));
  if (!backendEvidence.includes('Intel Tiger Lake Vulkan')) {
    errors.push('backend evidence matrix must include Intel Tiger Lake Vulkan');
  }
  if (readme.includes('assets/readme/backend-evidence-summary.svg')) {
    errors.push('README.md must link current evidence, not the legacy SVG');
  }
  if (!readme.includes('reports/claim-index.json')) {
    errors.push('README.md must reference reports/claim-index.json');
  }

  const packageReadme = readText(resolve(root, 'packages', 'doe-gpu', 'README.md'));
  for (const owner of ['reports/claim-index.json', 'docs/public-claim-boundary.md']) {
    if (!packageReadme.includes(owner.replace(/\.md$/, ".doc.jsonl"))) {
      errors.push(`packages/doe-gpu/README.md must link the evidence owner ${owner}`);
    }
  }
  const browserBoundaries = ["browser's incumbent WebGPU", "browser's existing WebGPU"];
  if (!browserBoundaries.some((boundary) => packageReadme.includes(boundary))) {
    errors.push('packages/doe-gpu/README.md must keep doe-gpu/browser boundary explicit');
  }
}

export function checkPublicClaimSurfaces(root = DEFAULT_ROOT) {
  const errors = [];
  validateClaimIndex(root, errors);
  validatePublicDocs(root, errors);
  return errors;
}

export function main(root = DEFAULT_ROOT) {
  const errors = checkPublicClaimSurfaces(root);
  if (errors.length > 0) {
    for (const error of errors) {
      console.error(`public-claim-surface check failed: ${error}`);
    }
    return 1;
  }
  console.log('public-claim-surface check passed');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
