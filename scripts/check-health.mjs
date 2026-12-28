#!/usr/bin/env node
// Run the schema gate and repository health checks.
//
// The C runtime owns its own style and size checks (make -C runtime/c check-style).
// Schema coverage and validation belong to bench/gates/schema_gate.py. This entry
// point owns Python size and retired root-directory checks.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PYTHON_MAX_LINES = 1200;
export const ORPHAN_DIRS = ['fawn', 'lean', 'zig'];

export const GOVERNED_OVERSIZE_PYTHON = new Set([
  'bench/browser/browser_gate.py',
  'bench/csl/tools/csl_sdk_driver.py',
  'bench/gates/claim_index_browser_release.py',
  'bench/gates/claim_index_browser_release_proof.py',
  'bench/lib/ecosystem_registry.py',
  'bench/native-compare/compare_doe_vs_tint_compilation.py',
  'bench/native_compare_modules/compare_assessment.py',
  'bench/runners/blocking_gates_args.py',
  'bench/runners/csl-runners/e2b_layer_block_smoke.py',
  'bench/runners/csl-runners/gemma_4_31b_layer_block_smoke.py',
  'bench/runners/csl-runners/manifest_dense_gemv_tiles.py',
  'bench/runners/csl-runners/manifest_kernel_probe_runner.py',
  'bench/tests/test_browser_benchmark_superset_checker.py',
  'bench/tests/test_browser_published_proof_surface.py',
  'bench/tests/test_browser_release_artifact_bundle.py',
  'bench/tests/test_browser_runtime_frontier_bundle.py',
  'bench/tests/test_claim_index_gate.py',
  'bench/tests/test_dawn_replacement_readiness_report.py',
  'bench/tests/test_int4ple_hostplan_runtime_timeout.py',
  'bench/tests/test_int4ple_scheduler_readiness.py',
  'bench/tests/test_manifest_kernel_probe_runner.py',
  'bench/tests/test_node_webgpu_executor.py',
  'bench/tools/build_dawn_replacement_readiness_report.py',
  'bench/tools/check_browser_published_proof_surface.py',
  'bench/tools/check_browser_release_artifact_bundle.py',
  'bench/tools/check_browser_release_package_inputs.py',
  'bench/tools/check_tint_compiler_frontier_bundle.py',
  'bench/tools/generate_e2b_layer_block_runner.py',
  'bench/tools/run_doe_csl_int4ple_transcript.py',
]);

const SKIPPED_DIR_NAMES = new Set(['out', 'node_modules', '.venv', '__pycache__']);

function isExcludedPart(part) {
  return part === 'vendor' || part.startsWith('vendor-') || SKIPPED_DIR_NAMES.has(part);
}

export function countLines(filePath) {
  const text = readFileSync(filePath, 'utf8');
  if (text.length === 0) return 0;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return text.charCodeAt(text.length - 1) === 10 ? count : count + 1;
}

function walkPythonFiles(dir, out) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (isExcludedPart(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkPythonFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.py')) {
      out.push(full);
    }
  }
}

function pythonExecutable() {
  if (process.env.PYTHON) return process.env.PYTHON;
  if (process.platform !== 'win32') return 'python3';
  const probe = spawnSync('python', ['--version'], { stdio: 'ignore' });
  return probe.error || probe.status !== 0 ? 'python3' : 'python';
}

export function runGate(relativePath, repoRoot = REPO_ROOT) {
  const fullPath = resolve(repoRoot, relativePath);
  if (!existsSync(fullPath)) {
    return [`missing gate: ${relativePath}`];
  }
  const completed = spawnSync(pythonExecutable(), [fullPath], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (completed.error) {
    return [`${relativePath}: ${completed.error.message}`];
  }
  if (completed.status === 0) return [];
  const detail = `${completed.stdout ?? ''}${completed.stderr ?? ''}`.trim();
  return [detail || `${relativePath} exited ${completed.status}`];
}

// ---------- check 1: Python file sizes ----------

export function checkPythonSizes(repoRoot = REPO_ROOT, dirs = [join(repoRoot, 'bench'), join(repoRoot, 'pipeline')]) {
  const failures = [];
  for (const dir of dirs) {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    const files = [];
    walkPythonFiles(dir, files);
    for (const filePath of files) {
      const rel = relative(repoRoot, filePath).replace(/\\/g, '/');
      if (GOVERNED_OVERSIZE_PYTHON.has(rel)) continue;
      const lines = countLines(filePath);
      if (lines > PYTHON_MAX_LINES) {
        failures.push(`  ${rel}: ${lines} lines (max ${PYTHON_MAX_LINES})`);
      }
    }
  }
  return failures;
}

// ---------- check 2: Config schema coverage and validation ----------

export function checkSchemaValidation(repoRoot = REPO_ROOT) {
  return runGate('bench/gates/schema_gate.py', repoRoot);
}

// ---------- check 3: Orphaned directories ----------

export function checkOrphanedDirs(repoRoot = REPO_ROOT) {
  const failures = [];
  for (const name of ORPHAN_DIRS) {
    const dir = join(repoRoot, name);
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      failures.push(`  ${name}/: orphaned top-level directory exists`);
    }
  }
  return failures;
}

export function main(repoRoot = REPO_ROOT) {
  let allPass = true;
  const checks = [
    ['Python file sizes (bench/ + pipeline/, max 1200 lines)', () => checkPythonSizes(repoRoot)],
    ['Schema validation', () => checkSchemaValidation(repoRoot)],
    ['Orphaned top-level directories', () => checkOrphanedDirs(repoRoot)],
  ];

  for (const [title, fn] of checks) {
    console.log(`--- ${title} ---`);
    const failures = fn();
    if (failures.length > 0) {
      allPass = false;
      console.log('FAIL');
      for (const line of failures) console.log(line);
    } else {
      console.log('PASS');
    }
    console.log();
  }

  if (allPass) {
    console.log('All checks passed.');
    return 0;
  }
  console.log('Some checks failed.');
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
