// Preregistered 7-arm E2 + U1 cross-origin, alpha-clear, and thread-safety challenger harness.
// Evaluates 7 preregistered browser arms plus a separate --disable-webgpu-doe fail-closed control,
// post-goto gpu_compositing precondition, >=10% complete-frame p50 & p95 promotion gate vs best unfused,
// identical-design Dawn attribution, and strict separation from command batching.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const E2_PREREGISTERED_ARMS = Object.freeze([
  'stock_chromium',
  'fawn_dawn',
  'dawn_best_unfused',
  'doe_unfused',
  'doe_alpha_fusion',
  'doe_full_fusion',
  'dawn_full_fusion',
]);

export const E2_UNFUSED_ARMS = Object.freeze([
  'stock_chromium',
  'fawn_dawn',
  'dawn_best_unfused',
  'doe_unfused',
]);

export const E2_NEGATIVE_CONTROL_ARM = 'doe_disabled';
export const E2_PROMOTION_THRESHOLD = 0.10; // >= 10% reduction (ratio <= 0.90) on both p50 and p95
export const E2_MIN_PROMOTION_SAMPLES = 30;
export const E2_REQUIRED_PROMOTION_TIMING_SEMANTICS = 'complete_frame_compositor_scanout';
export const E2_BOOTSTRAP_RESAMPLES = 2000;
export const E2_BOOTSTRAP_SEED = 20261229;

const REQUIRED_ORACLES = Object.freeze([
  'opaqueAlphaPassed',
  'premulAlphaPassed',
  'crossOriginPassed',
  'threadStressPassed',
]);

const EXPECTED_FUSION_MODES = Object.freeze({
  doe_alpha_fusion: 'alpha_only',
  doe_full_fusion: 'full_fusion',
  dawn_full_fusion: 'full_fusion',
});

const DOE_EXECUTING_ARMS = new Set(['doe_unfused', 'doe_alpha_fusion', 'doe_full_fusion']);

const EXCLUDED_BATCHING_OWNERS = Object.freeze([
  'runtime/c/native/src/fused_commands.c',
  'runtime/c/native/src/queue_bundle.c',
]);

const EXPECTED_OPAQUE_QUADS = Object.freeze({
  tl: [255, 0, 0, 255],
  tr: [0, 255, 0, 255],
  bl: [0, 0, 255, 255],
  br: [255, 255, 0, 255],
});

const EXPECTED_IFRAME_QUADS = Object.freeze({
  tl: [0, 255, 255, 255],
  tr: [255, 0, 255, 255],
  bl: [255, 255, 255, 255],
  br: [255, 0, 0, 255],
});

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

const baseNameOf = p => String(p ?? '').split(/[\\/]/).pop() ?? '';

const normalizeForPathCompare = (p, platform) => {
  const s = String(p ?? '').trim();
  if (!s) return '';
  return platform === 'win32' ? s.replace(/\//g, '\\').toLowerCase() : s;
};

export function parseProviderModules({
  platform = process.platform,
  gpuPid = null,
  source = null,
  moduleNames = [],
  modulePaths = [],
  expectedLibraryPath = null,
  error = null,
} = {}) {
  if (error) {
    return {
      measured: false,
      gpuPid,
      platform,
      source,
      doeRuntimeMapped: null,
      doeCompilerMapped: null,
      matchedLibraryPaths: [],
      expectedLibraryPathMatched: null,
      matches: [],
      loadedArtifacts: [],
      error: String(error),
    };
  }
  const runtimeRe = platform === 'win32'
    ? /^webgpu_doe_c\.dll$/i
    : platform === 'darwin'
      ? /^libwebgpu_doe_c\.dylib$/
      : /^libwebgpu_doe_c\.so(?:\.\d+)*$/;
  const compilerRe = platform === 'win32'
    ? /^doe_compiler\.dll$/i
    : platform === 'darwin'
      ? /^libdoe_compiler\.dylib$/
      : /^libdoe_compiler\.so(?:\.\d+)*$/;
  const relevantRe = platform === 'win32'
    ? /doe|webgpu|d3d12|dxil|dxcompiler/i
    : platform === 'darwin'
      ? /doe|webgpu/i
      : /doe|webgpu|vulkan|mesa/i;

  const cleanPaths = [...new Set(modulePaths.filter(p => typeof p === 'string' && p.trim()))];
  const cleanNames = [...new Set([
    ...moduleNames.filter(n => typeof n === 'string' && n.trim()).map(baseNameOf),
    ...cleanPaths.map(baseNameOf),
  ].filter(Boolean))];

  if (cleanNames.length === 0 && cleanPaths.length === 0) {
    return {
      measured: false,
      gpuPid,
      platform,
      source,
      doeRuntimeMapped: null,
      doeCompilerMapped: null,
      matchedLibraryPaths: [],
      expectedLibraryPathMatched: null,
      matches: [],
      loadedArtifacts: [],
      error: 'empty_module_inventory',
    };
  }

  const matchedLibraryPaths = cleanPaths.filter(p => runtimeRe.test(baseNameOf(p))).sort();
  const doeRuntimeMapped = cleanNames.some(n => runtimeRe.test(n));
  const doeCompilerMapped = cleanNames.some(n => compilerRe.test(n));
  const expectedNorm = expectedLibraryPath ? normalizeForPathCompare(expectedLibraryPath, platform) : '';
  const expectedLibraryPathMatched = expectedNorm
    ? matchedLibraryPaths.some(p => normalizeForPathCompare(p, platform) === expectedNorm)
    : null;

  return {
    measured: true,
    gpuPid,
    platform,
    source,
    doeRuntimeMapped,
    doeCompilerMapped,
    matchedLibraryPaths,
    expectedLibraryPathMatched,
    matches: cleanNames.filter(n => relevantRe.test(n)).sort(),
    loadedArtifacts: cleanPaths.filter(p => relevantRe.test(baseNameOf(p))).sort(),
    error: null,
  };
}

export function inspectGpuProcessProviderProof(gpuPid, { expectedLibraryPath = null, platform = process.platform } = {}) {
  const pid = Number(gpuPid);
  if (!Number.isInteger(pid) || pid <= 0) {
    return parseProviderModules({ platform, gpuPid: null, source: null, error: 'invalid_or_missing_gpu_process_pid' });
  }
  try {
    if (platform === 'darwin') {
      const out = execFileSync('lsof', ['-p', String(pid), '-Fn'], { encoding: 'utf8', timeout: 30000 });
      const paths = out.split('\n').filter(l => l.startsWith('n/')).map(l => l.slice(1).trim());
      return parseProviderModules({
        platform, gpuPid: pid, source: 'darwin_lsof',
        modulePaths: paths, expectedLibraryPath,
      });
    }
    if (platform === 'linux') {
      const maps = readFileSync(`/proc/${pid}/maps`, 'utf8');
      const paths = maps
        .split('\n')
        .map(l => l.trim().split(/\s+/)[5])
        .filter(p => p && p.startsWith('/'));
      return parseProviderModules({
        platform, gpuPid: pid, source: 'linux_proc_maps',
        modulePaths: paths, expectedLibraryPath,
      });
    }
    if (platform === 'win32') {
      const raw = execFileSync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command',
          `@((Get-Process -Id ${pid}).Modules | Select-Object ModuleName,FileName) | ConvertTo-Json -Compress`],
        { encoding: 'utf8', timeout: 30000 },
      ) || '[]';
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
      return parseProviderModules({
        platform, gpuPid: pid, source: 'win32_get_process_modules',
        moduleNames: list.map(m => m?.ModuleName).filter(Boolean),
        modulePaths: list.map(m => m?.FileName).filter(Boolean),
        expectedLibraryPath,
      });
    }
    return parseProviderModules({ platform, gpuPid: pid, source: null, error: `unsupported_platform:${platform}` });
  } catch (error) {
    return parseProviderModules({ platform, gpuPid: pid, source: null, error: String(error?.message ?? error) });
  }
}

const VALID_FUSION_STAGES = new Set(['renderer_skip', 'viz_gpu', 'viz_overlay', 'gpu_mailbox', 'd3d_interop']);
const E2_FULL_FUSION_D3D_CACHE_DESIGN_ID = 'e2-full-fusion-d3d-cache-v1';
const E2_FULL_FUSION_DCOMP_DESIGN_ID = 'e2-full-fusion-dcomp-v1';
const VALID_ZERO_COPY_ROUTES = new Set(['zero_copy']);
const FUSION_PROOF_FIELD_ALIASES = Object.freeze({
  stage: 'stage',
  arm: 'arm',
  mode: 'mode',
  design_id: 'designId',
  designId: 'designId',
  runtime_route: 'runtimeRoute',
  runtimeRoute: 'runtimeRoute',
  frames_fused: 'framesFused',
  framesFused: 'framesFused',
  skia_staging_fallback: 'skiaStagingFallback',
  skiaStagingFallback: 'skiaStagingFallback',
});
const RAW_STAGING_FALLBACK_RE =
  /\b(?:AssociateMailboxUsingSkiaFallback|E2_FUSION_STAGING_FALLBACK|runtime_skia_fallback_mailbox|CreateFallbackImage)\b|\bruntime_canvas_route:\s*skia_staging\b|Failed to create the promise sk image|Failed to create fallback graphite backend texture|Failed to fulfill the promise texture|Failed to insert recording|Could not create backend texture|Failed to begin scoped read access|BeginScopedReadAccess\s+failed/i;

function extractTopLevelJsonKeys(jsonStr) {
  const keys = [];
  let depth = 0;
  let i = 0;
  while (i < jsonStr.length) {
    const ch = jsonStr[i];
    if (ch === '{' || ch === '[') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth -= 1;
      i += 1;
      continue;
    }
    if (ch === '"') {
      const start = i;
      i += 1;
      let escaped = false;
      while (i < jsonStr.length) {
        const c = jsonStr[i];
        if (escaped) {
          escaped = false;
        } else if (c === '\\') {
          escaped = true;
        } else if (c === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      if (depth === 1) {
        let j = i;
        while (j < jsonStr.length && /\s/.test(jsonStr[j])) j += 1;
        if (jsonStr[j] === ':') {
          try {
            keys.push(JSON.parse(jsonStr.slice(start, i)));
          } catch {
            return null;
          }
        }
      }
      continue;
    }
    i += 1;
  }
  return keys;
}

function safeSumNonNegative(values) {
  let total = 0;
  for (const v of values) {
    if (!Number.isSafeInteger(v) || v < 0) return null;
    if (total > Number.MAX_SAFE_INTEGER - v) return null;
    total += v;
  }
  return total;
}

export function parseFusionProofFromLogs(logText, { expectedArm = null } = {}) {
  const text = String(logText ?? '');
  const expectedMode = expectedArm && Object.hasOwn(EXPECTED_FUSION_MODES, expectedArm)
    ? EXPECTED_FUSION_MODES[expectedArm]
    : null;
  const records = [];
  let rawStagingFallbackDetected = false;
  let proofLinesSeen = 0;
  let malformedProofLines = 0;
  let duplicateProofFields = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    // Reject page/renderer console.log spoofing in Chromium logs.
    if (/\bCONSOLE\(\d+\)/i.test(rawLine)) continue;
    if (RAW_STAGING_FALLBACK_RE.test(rawLine)) {
      rawStagingFallbackDetected = true;
    }
    const idx = rawLine.indexOf('E2_FUSION_PROOF');
    if (idx < 0) continue;
    proofLinesSeen += 1;
    const payload = rawLine.slice(idx + 'E2_FUSION_PROOF'.length).trim();
    if (!payload) {
      malformedProofLines += 1;
      continue;
    }
    if (payload.startsWith('{')) {
      let obj = null;
      try {
        obj = JSON.parse(payload);
      } catch {
        malformedProofLines += 1;
        continue;
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        malformedProofLines += 1;
        continue;
      }
      const rawKeys = extractTopLevelJsonKeys(payload);
      if (rawKeys === null) {
        malformedProofLines += 1;
        continue;
      }
      const seenCanon = new Set();
      let lineMalformed = false;
      let lineDuplicate = false;
      for (const rawKey of rawKeys) {
        const canonKey = Object.hasOwn(FUSION_PROOF_FIELD_ALIASES, rawKey)
          ? FUSION_PROOF_FIELD_ALIASES[rawKey]
          : null;
        if (!canonKey) {
          lineMalformed = true;
          continue;
        }
        if (seenCanon.has(canonKey)) {
          lineDuplicate = true;
        } else {
          seenCanon.add(canonKey);
        }
      }
      const normalized = {
        stage: null,
        arm: null,
        mode: null,
        designId: null,
        runtimeRoute: null,
        framesFused: null,
        skiaStagingFallback: null,
      };
      for (const [rawKey, val] of Object.entries(obj)) {
        const canonKey = Object.hasOwn(FUSION_PROOF_FIELD_ALIASES, rawKey)
          ? FUSION_PROOF_FIELD_ALIASES[rawKey]
          : null;
        if (!canonKey) {
          lineMalformed = true;
          continue;
        }
        if (canonKey === 'framesFused' || canonKey === 'skiaStagingFallback') {
          if (!Number.isSafeInteger(val)) {
            lineMalformed = true;
          } else {
            normalized[canonKey] = val;
          }
        } else {
          if (typeof val !== 'string' || !val.trim()) {
            lineMalformed = true;
          } else {
            normalized[canonKey] = val.trim();
          }
        }
      }
      if (lineDuplicate) duplicateProofFields += 1;
      if (lineMalformed) malformedProofLines += 1;
      records.push(normalized);
    } else {
      const normalized = {
        stage: null,
        arm: null,
        mode: null,
        designId: null,
        runtimeRoute: null,
        framesFused: null,
        skiaStagingFallback: null,
      };
      const seenCanon = new Set();
      let lineMalformed = false;
      let lineDuplicate = false;
      for (const token of payload.split(/\s+/)) {
        const eq = token.indexOf('=');
        if (eq <= 0 || eq >= token.length - 1) {
          lineMalformed = true;
          continue;
        }
        const rawKey = token.slice(0, eq);
        const rawVal = token.slice(eq + 1);
        const canonKey = Object.hasOwn(FUSION_PROOF_FIELD_ALIASES, rawKey)
          ? FUSION_PROOF_FIELD_ALIASES[rawKey]
          : null;
        if (!canonKey) {
          lineMalformed = true;
          continue;
        }
        if (seenCanon.has(canonKey)) {
          lineDuplicate = true;
        } else {
          seenCanon.add(canonKey);
        }
        if (canonKey === 'framesFused' || canonKey === 'skiaStagingFallback') {
          const parsedNum = /^-?\d+$/.test(rawVal) ? Number(rawVal) : Number.NaN;
          if (!Number.isSafeInteger(parsedNum)) {
            lineMalformed = true;
          } else {
            normalized[canonKey] = parsedNum;
          }
        } else {
          if (!rawVal.trim()) {
            lineMalformed = true;
          } else {
            normalized[canonKey] = rawVal.trim();
          }
        }
      }
      if (lineDuplicate) duplicateProofFields += 1;
      if (lineMalformed) malformedProofLines += 1;
      records.push(normalized);
    }
  }

  if (records.length === 0) {
    let emptyReason = 'no_runtime_fusion_proof_emitted';
    if (rawStagingFallbackDetected) emptyReason = 'skia_staging_fallback_detected:raw_log_signal';
    else if (duplicateProofFields > 0) emptyReason = 'duplicate_fusion_proof_field';
    else if (malformedProofLines > 0) emptyReason = 'malformed_fusion_proof_line';
    return {
      verified: false,
      source: 'runtime_log',
      arm: null,
      mode: null,
      designId: null,
      runtimeRoute: null,
      framesFused: 0,
      skiaStagingFallback: rawStagingFallbackDetected ? 1 : null,
      matchedLines: proofLinesSeen,
      malformedProofLines,
      duplicateProofFields,
      reason: emptyReason,
    };
  }

  const arms = [...new Set(records.map(r => r.arm).filter(Boolean))];
  const anyMissingMode = records.some(r => !r.mode);
  const anyMissingDesignId = records.some(r => !r.designId);
  const modes = [...new Set(records.map(r => r.mode).filter(Boolean))];
  const designIds = [...new Set(records.map(r => r.designId).filter(Boolean))];
  const unknownStages = [...new Set(records.map(r => r.stage).filter(s => s && !VALID_FUSION_STAGES.has(s)))];
  const anyRecordStagingRoute = records.some(r => r.runtimeRoute === 'skia_staging');
  const positiveFallbackValues = records
    .filter(r => Number.isSafeInteger(r.skiaStagingFallback) && r.skiaStagingFallback > 0)
    .map(r => r.skiaStagingFallback);
  const hasPositiveFallback = positiveFallbackValues.length > 0;
  const positiveFallbackSum = hasPositiveFallback ? safeSumNonNegative(positiveFallbackValues) : 0;
  const anyNegativeFallback = records.some(r => Number.isSafeInteger(r.skiaStagingFallback) && r.skiaStagingFallback < 0);
  const anyInvalidFrames = records.some(
    r => r.framesFused !== null && (!Number.isSafeInteger(r.framesFused) || r.framesFused < 0),
  );
  const gpuMailboxRecords = records.filter(r => r.stage === 'gpu_mailbox');
  const invalidGpuMailbox = gpuMailboxRecords.some(
    r => !VALID_ZERO_COPY_ROUTES.has(r.runtimeRoute) || r.skiaStagingFallback !== 0 ||
      (r.framesFused !== null && (!Number.isSafeInteger(r.framesFused) || r.framesFused < 0)),
  );

  let reason = null;
  let reportedRoute = null;
  let reportedFrames = 0;
  let reportedFallback = hasPositiveFallback
    ? positiveFallbackSum
    : (rawStagingFallbackDetected ? 1 : null);
  let rendererFramesFused = null;
  let vizGpuFramesFused = null;
  let vizOverlayFramesFused = null;
  let d3dInteropCacheHits = null;

  if (rawStagingFallbackDetected || anyRecordStagingRoute || hasPositiveFallback) {
    const detail = rawStagingFallbackDetected
      ? 'raw_log_signal'
      : (hasPositiveFallback
        ? (positiveFallbackSum === null ? 'overflow' : String(positiveFallbackSum))
        : 'skia_staging_route');
    reason = `skia_staging_fallback_detected:${detail}`;
    reportedFallback = positiveFallbackSum === null
      ? Number.MAX_SAFE_INTEGER
      : Math.max(positiveFallbackSum, anyRecordStagingRoute || rawStagingFallbackDetected ? 1 : 0);
  } else if (duplicateProofFields > 0) {
    reason = 'duplicate_fusion_proof_field';
  } else if (malformedProofLines > 0) {
    reason = 'malformed_fusion_proof_line';
  } else if (anyNegativeFallback) {
    reason = 'skia_staging_fallback_detected:negative';
  } else if (anyInvalidFrames) {
    reason = 'invalid_or_negative_frames_fused';
  } else if (unknownStages.length > 0) {
    reason = `invalid_fusion_stage:${unknownStages.join(',')}`;
  } else if (invalidGpuMailbox) {
    reason = 'invalid_or_fallback_gpu_mailbox_proof';
  } else if (arms.length > 1) {
    reason = `conflicting_arm:${arms.join(',')}`;
  } else if (expectedArm && arms.length === 1 && arms[0] !== expectedArm) {
    reason = `arm_mismatch:expected_${expectedArm}_got_${arms[0]}`;
  } else if (anyMissingMode || modes.length !== 1 || !['alpha_only', 'full_fusion'].includes(modes[0])) {
    reason = `invalid_or_conflicting_mode:${anyMissingMode ? 'missing' : (modes.join(',') || 'missing')}`;
  } else if (expectedMode && modes[0] !== expectedMode) {
    reason = `mode_mismatch:expected_${expectedMode}_got_${modes[0]}`;
  } else if (anyMissingDesignId || designIds.length !== 1) {
    reason = `invalid_or_conflicting_design_id:${anyMissingDesignId ? 'missing' : (designIds.join(',') || 'missing')}`;
  } else {
    const hasAnyStage = records.some(r => r.stage !== null);
    const requireSplitStages = modes[0] === 'alpha_only' || modes[0] === 'full_fusion' || hasAnyStage;
    if (requireSplitStages) {
      const rendererRecords = records.filter(r => r.stage === 'renderer_skip');
      const vizGpuRecords = records.filter(r => r.stage === 'viz_gpu');
      const vizOverlayRecords = records.filter(r => r.stage === 'viz_overlay');
      const d3dInteropRecords = records.filter(r => r.stage === 'd3d_interop');
      const unstagedRecords = records.filter(r => r.stage === null);
      const rendererHasGpuFields = rendererRecords.some(
        r => r.runtimeRoute !== null || r.skiaStagingFallback !== null,
      );
      const isD3dCacheDesign =
        modes[0] === 'full_fusion' && designIds[0] === E2_FULL_FUSION_D3D_CACHE_DESIGN_ID;
      const isDcompDesign =
        modes[0] === 'full_fusion' && designIds[0] === E2_FULL_FUSION_DCOMP_DESIGN_ID;
      if (modes[0] === 'alpha_only' && d3dInteropRecords.length > 0) {
        reason = 'unexpected_d3d_interop_stage_for_alpha_only';
      } else if (modes[0] === 'alpha_only' && vizOverlayRecords.length > 0) {
        reason = 'unexpected_viz_overlay_stage_for_alpha_only';
      } else if (isD3dCacheDesign && vizOverlayRecords.length > 0) {
        reason = 'unexpected_viz_overlay_stage_for_d3d_cache_v1';
      } else if (rendererRecords.length === 0) {
        reason = 'missing_renderer_skip_proof';
      } else if (modes[0] === 'alpha_only' && vizGpuRecords.length === 0) {
        reason = 'missing_gpu_routing_proof';
      } else if (modes[0] === 'full_fusion' && vizGpuRecords.length === 0 && vizOverlayRecords.length === 0) {
        reason = 'missing_gpu_routing_proof';
      } else if (isD3dCacheDesign && d3dInteropRecords.length === 0) {
        reason = 'missing_d3d_interop_cache_proof';
      } else if (isDcompDesign && d3dInteropRecords.length === 0 && vizOverlayRecords.length === 0) {
        reason = 'missing_full_fusion_dcomp_or_interop_proof';
      } else if (unstagedRecords.length > 0) {
        reason = 'invalid_fusion_stage:unstaged';
      } else if (rendererHasGpuFields) {
        reason = 'unexpected_gpu_fields_on_renderer_stage';
      } else {
        const rendererInvalid = rendererRecords.some(r => !Number.isSafeInteger(r.framesFused) || r.framesFused < 0);
        const vizInvalidFrames = vizGpuRecords.some(r => !Number.isSafeInteger(r.framesFused) || r.framesFused < 0);
        const vizInvalidFallback = vizGpuRecords.some(r => r.skiaStagingFallback !== 0);
        const vizRoutes = [...new Set(vizGpuRecords.map(r => r.runtimeRoute).filter(Boolean))];
        const vizInvalidRoute = vizGpuRecords.some(r => !VALID_ZERO_COPY_ROUTES.has(r.runtimeRoute));
        const overlayInvalidFrames = vizOverlayRecords.some(r => !Number.isSafeInteger(r.framesFused) || r.framesFused < 0);
        const overlayInvalidFallback = vizOverlayRecords.some(r => r.skiaStagingFallback !== 0);
        const overlayRoutes = [...new Set(vizOverlayRecords.map(r => r.runtimeRoute).filter(Boolean))];
        const overlayInvalidRoute = vizOverlayRecords.some(r => !VALID_ZERO_COPY_ROUTES.has(r.runtimeRoute));
        const d3dInvalidMeta = d3dInteropRecords.some(
          r => !VALID_ZERO_COPY_ROUTES.has(r.runtimeRoute) || r.skiaStagingFallback !== 0,
        );
        const d3dInvalidFrames = d3dInteropRecords.some(
          r => !Number.isSafeInteger(r.framesFused) || r.framesFused < 0,
        );
        const rendererSum = rendererInvalid ? null : safeSumNonNegative(rendererRecords.map(r => r.framesFused));
        const vizSum = vizGpuRecords.length === 0
          ? null
          : (vizInvalidFrames ? null : safeSumNonNegative(vizGpuRecords.map(r => r.framesFused)));
        const overlaySum = vizOverlayRecords.length === 0
          ? null
          : (overlayInvalidFrames ? null : safeSumNonNegative(vizOverlayRecords.map(r => r.framesFused)));
        const d3dSum = d3dInteropRecords.length === 0
          ? null
          : (d3dInvalidFrames ? null : safeSumNonNegative(d3dInteropRecords.map(r => r.framesFused)));
        rendererFramesFused = rendererSum;
        if (vizGpuRecords.length > 0) {
          vizGpuFramesFused = vizSum;
        }
        if (vizOverlayRecords.length > 0) {
          vizOverlayFramesFused = overlaySum;
        }
        if (d3dInteropRecords.length > 0) {
          d3dInteropCacheHits = d3dSum;
        }
        const combinedDisplayRoutes = [...new Set([...vizRoutes, ...overlayRoutes])];
        const displayGpuSum =
          (vizGpuRecords.length > 0 && vizSum === null) ||
          (vizOverlayRecords.length > 0 && overlaySum === null)
            ? null
            : safeSumNonNegative([vizSum ?? 0, overlaySum ?? 0]);
        if ((vizGpuRecords.length > 0 && (vizInvalidRoute || vizRoutes.length !== 1)) ||
            (vizOverlayRecords.length > 0 && (overlayInvalidRoute || overlayRoutes.length !== 1)) ||
            combinedDisplayRoutes.length !== 1) {
          reason = `invalid_or_fallback_runtime_route:${combinedDisplayRoutes.join(',') || 'missing'}`;
        } else if (vizInvalidFallback || overlayInvalidFallback) {
          reason = 'skia_staging_fallback_detected:missing';
        } else if (d3dInvalidMeta) {
          reason = 'invalid_or_fallback_d3d_interop_proof';
        } else if (d3dInteropRecords.length > 0 && d3dInvalidFrames) {
          reason = 'nonpositive_frames_fused:d3d_interop:missing';
        } else if (d3dInteropRecords.length > 0 && d3dSum === null) {
          reason = 'unsafe_or_overflowing_fusion_count:d3d_interop';
        } else if (d3dInteropRecords.length > 0 && d3dSum <= 0) {
          reason = `nonpositive_frames_fused:d3d_interop:${d3dSum}`;
        } else if (rendererInvalid) {
          reason = 'nonpositive_frames_fused:renderer_skip:missing';
        } else if (rendererSum === null) {
          reason = 'unsafe_or_overflowing_fusion_count:renderer_skip';
        } else if (rendererSum <= 0) {
          reason = `nonpositive_frames_fused:renderer_skip:${rendererSum}`;
        } else if (vizGpuRecords.length > 0 && vizInvalidFrames) {
          reason = 'nonpositive_frames_fused:viz_gpu:missing';
        } else if (vizGpuRecords.length > 0 && vizSum === null) {
          reason = 'unsafe_or_overflowing_fusion_count:viz_gpu';
        } else if (vizGpuRecords.length > 0 && vizSum <= 0) {
          reason = `nonpositive_frames_fused:viz_gpu:${vizSum}`;
        } else if (vizOverlayRecords.length > 0 && overlayInvalidFrames) {
          reason = 'nonpositive_frames_fused:viz_overlay:missing';
        } else if (vizOverlayRecords.length > 0 && overlaySum === null) {
          reason = 'unsafe_or_overflowing_fusion_count:viz_overlay';
        } else if (vizOverlayRecords.length > 0 && overlaySum <= 0) {
          reason = `nonpositive_frames_fused:viz_overlay:${overlaySum}`;
        } else if (displayGpuSum === null) {
          reason = 'unsafe_or_overflowing_fusion_count:display_gpu';
        } else {
          reportedRoute = combinedDisplayRoutes[0];
          reportedFrames = Math.min(rendererSum, displayGpuSum);
          reportedFallback = 0;
        }
      }
    } else {
      const routes = [...new Set(records.map(r => r.runtimeRoute).filter(Boolean))];
      const invalidRoute = records.some(r => !VALID_ZERO_COPY_ROUTES.has(r.runtimeRoute));
      const hasInvalidFrameCount = records.some(r => !Number.isSafeInteger(r.framesFused) || r.framesFused < 0);
      const totalFramesFused = hasInvalidFrameCount ? null : safeSumNonNegative(records.map(r => r.framesFused));
      const hasInvalidFallback = records.some(r => r.skiaStagingFallback !== 0);
      if (invalidRoute || routes.length !== 1) {
        reason = `invalid_or_fallback_runtime_route:${routes.join(',') || 'missing'}`;
      } else if (hasInvalidFallback) {
        reason = 'skia_staging_fallback_detected:missing';
      } else if (hasInvalidFrameCount) {
        reason = 'nonpositive_frames_fused:missing';
      } else if (totalFramesFused === null) {
        reason = 'unsafe_or_overflowing_fusion_count';
      } else if (totalFramesFused <= 0) {
        reason = `nonpositive_frames_fused:${totalFramesFused}`;
      } else {
        reportedRoute = routes[0];
        reportedFrames = totalFramesFused;
        reportedFallback = 0;
      }
    }
  }

  return {
    verified: reason === null,
    source: 'runtime_log',
    arm: arms.length === 1 ? arms[0] : null,
    mode: modes.length === 1 ? modes[0] : null,
    designId: designIds.length === 1 ? designIds[0] : null,
    runtimeRoute: reportedRoute,
    framesFused: reportedFrames,
    skiaStagingFallback: reportedFallback,
    ...(rendererFramesFused !== null ? { rendererFramesFused } : {}),
    ...(vizGpuFramesFused !== null ? { vizGpuFramesFused } : {}),
    ...(vizOverlayFramesFused !== null ? { vizOverlayFramesFused } : {}),
    ...(d3dInteropCacheHits !== null ? { d3dInteropCacheHits } : {}),
    matchedLines: proofLinesSeen,
    malformedProofLines,
    duplicateProofFields,
    reason,
  };
}

export function percentile(values, q) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)];
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function bootstrapRatioCI(candidateValues, referenceValues, q, resamples = E2_BOOTSTRAP_RESAMPLES, seed = E2_BOOTSTRAP_SEED) {
  if (!candidateValues.length || !referenceValues.length) return null;
  const rand = mulberry32(seed);
  const pointCand = percentile(candidateValues, q);
  const pointRef = percentile(referenceValues, q);
  const pointRatio = pointRef > 0 ? pointCand / pointRef : Number.POSITIVE_INFINITY;
  const ratios = [];
  for (let b = 0; b < resamples; b += 1) {
    const sampleA = new Array(candidateValues.length);
    for (let i = 0; i < candidateValues.length; i += 1) {
      sampleA[i] = candidateValues[Math.floor(rand() * candidateValues.length)];
    }
    const sampleB = new Array(referenceValues.length);
    for (let i = 0; i < referenceValues.length; i += 1) {
      sampleB[i] = referenceValues[Math.floor(rand() * referenceValues.length)];
    }
    const statA = percentile(sampleA, q);
    const statB = percentile(sampleB, q);
    ratios.push(statB > 0 ? statA / statB : Number.POSITIVE_INFINITY);
  }
  ratios.sort((a, b) => a - b);
  return {
    candidate: pointCand,
    reference: pointRef,
    ratio: pointRatio,
    reductionFraction: Number.isFinite(pointRatio) ? 1 - pointRatio : null,
    ci95: [
      ratios[Math.floor(0.025 * resamples)],
      ratios[Math.max(0, Math.floor(0.975 * resamples) - 1)],
    ],
  };
}

function isCleanUnfusedProof(proof) {
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return false;
  if (proof.verified !== false) return false;
  if (proof.mode != null || proof.designId != null || proof.runtimeRoute != null || proof.arm != null) return false;
  if (proof.framesFused !== undefined && proof.framesFused !== 0) return false;
  if (proof.matchedLines !== undefined && proof.matchedLines !== 0) return false;
  if (proof.malformedProofLines !== undefined && proof.malformedProofLines !== 0) return false;
  if (proof.duplicateProofFields !== undefined && proof.duplicateProofFields !== 0) return false;
  if (proof.rendererFramesFused != null || proof.vizGpuFramesFused != null ||
      proof.vizOverlayFramesFused != null || proof.d3dInteropCacheHits != null ||
      proof.skiaStagingFallback != null) {
    return false;
  }
  if (proof.reason !== undefined && proof.reason !== 'no_runtime_fusion_proof_emitted') return false;
  return true;
}

export function evaluateE2Campaign(armReceipts, { negativeControl = null } = {}) {
  const blockers = [];
  const diagnosticReasons = [];

  for (const arm of E2_PREREGISTERED_ARMS) {
    if (!armReceipts[arm]) blockers.push(`missing_preregistered_arm:${arm}`);
  }
  if (!negativeControl) {
    blockers.push(`missing_negative_control:${E2_NEGATIVE_CONTROL_ARM}`);
  } else if (
    negativeControl.arm !== E2_NEGATIVE_CONTROL_ARM ||
    negativeControl.passed !== true ||
    negativeControl.controls?.webgpuAvailable !== true ||
    negativeControl.controls?.adapterAvailable !== false ||
    negativeControl.providerProof?.measured !== true ||
    Boolean(negativeControl.providerProof?.error) ||
    negativeControl.providerProof?.doeRuntimeMapped !== false
  ) {
    blockers.push('fail_closed_negative_control_failed');
  }

  for (const arm of E2_PREREGISTERED_ARMS) {
    const rec = armReceipts[arm];
    if (!rec) continue;
    if (rec.arm !== arm) {
      blockers.push(`mismatched_arm_identity:${arm}:got_${rec.arm ?? 'missing'}`);
    }
    if (rec.passed !== true) blockers.push(`arm_failed:${arm}:${rec.failure?.message ?? 'unknown'}`);
    if (rec.compositorEnvironment?.gpuCompositingAfterGoto !== 'enabled') {
      diagnosticReasons.push(`gpu_compositing_not_enabled:${arm}:${rec.compositorEnvironment?.gpuCompositingAfterGoto ?? 'unknown'}`);
    }
    if (rec.fusionScope?.isCommandBatchingSeparated !== true) {
      blockers.push(`command_batching_not_separated:${arm}`);
    }
    const expectDoeMapped = DOE_EXECUTING_ARMS.has(arm);
    if (
      rec.providerProof?.measured !== true ||
      Boolean(rec.providerProof?.error) ||
      rec.providerProof?.doeRuntimeMapped !== expectDoeMapped ||
      (expectDoeMapped && rec.providerProof?.expectedLibraryPathMatched !== true)
    ) {
      blockers.push(`provider_proof_mismatch:${arm}:expected_doe_${expectDoeMapped}_got_${String(rec.providerProof?.doeRuntimeMapped)}`);
    }
    const oracles = rec.controls?.oracles;
    for (const key of REQUIRED_ORACLES) {
      if (oracles?.[key] !== true) {
        blockers.push(`oracle_not_passed:${arm}:${key}`);
      }
    }
    const timingSemantics = rec.controls?.frameTiming?.timingSemantics ?? null;
    if (timingSemantics !== E2_REQUIRED_PROMOTION_TIMING_SEMANTICS) {
      if (timingSemantics === 'host_submit_to_onSubmittedWorkDone') {
        diagnosticReasons.push(`host_submit_timing_not_compositor_scanout:${arm}`);
      } else {
        blockers.push(`invalid_timing_semantics:${arm}:${timingSemantics ?? 'missing'}`);
      }
    }
    const samples = rec.controls?.frameTiming?.completeFrameMs;
    if (!Array.isArray(samples) || samples.length === 0) {
      blockers.push(`missing_frame_samples:${arm}`);
    } else {
      const invalidIdx = samples.findIndex(v => typeof v !== 'number' || !Number.isFinite(v) || v <= 0);
      if (invalidIdx >= 0) {
        blockers.push(`invalid_frame_sample:${arm}:index_${invalidIdx}:${String(samples[invalidIdx])}`);
      }
      if (samples.length < 3) {
        blockers.push(`insufficient_frame_samples:${arm}:${samples.length}`);
      } else if (samples.length < E2_MIN_PROMOTION_SAMPLES) {
        diagnosticReasons.push(`below_promotion_sample_floor:${arm}:${samples.length}_lt_${E2_MIN_PROMOTION_SAMPLES}`);
      }
    }
    if (Object.hasOwn(EXPECTED_FUSION_MODES, arm)) {
      const proof = rec.fusionProof;
      const expectedMode = EXPECTED_FUSION_MODES[arm];
      const hasVizGpu = proof?.vizGpuFramesFused != null;
      const hasVizOverlay = proof?.vizOverlayFramesFused != null;
      const hasD3dInterop = proof?.d3dInteropCacheHits != null;
      const validVizGpu = !hasVizGpu || (Number.isSafeInteger(proof.vizGpuFramesFused) && proof.vizGpuFramesFused > 0);
      const validVizOverlay = !hasVizOverlay || (Number.isSafeInteger(proof.vizOverlayFramesFused) && proof.vizOverlayFramesFused > 0);
      const validD3dInterop = !hasD3dInterop || (Number.isSafeInteger(proof.d3dInteropCacheHits) && proof.d3dInteropCacheHits > 0);
      const displayGpuTotal = validVizGpu && validVizOverlay
        ? safeSumNonNegative([hasVizGpu ? proof.vizGpuFramesFused : 0, hasVizOverlay ? proof.vizOverlayFramesFused : 0])
        : null;
      const missingSplitStageCounts =
        !Number.isSafeInteger(proof?.rendererFramesFused) || proof.rendererFramesFused <= 0 ||
        !validVizGpu || !validVizOverlay || !validD3dInterop ||
        (expectedMode === 'alpha_only' && !hasVizGpu) ||
        (expectedMode === 'full_fusion' && !hasVizGpu && !hasVizOverlay) ||
        displayGpuTotal === null || displayGpuTotal <= 0 ||
        proof.framesFused > Math.min(proof.rendererFramesFused, displayGpuTotal);
      const unexpectedAlphaStages = expectedMode === 'alpha_only' &&
        (hasD3dInterop || hasVizOverlay);
      const invalidFullD3dCacheProof = expectedMode === 'full_fusion' &&
        proof?.designId === E2_FULL_FUSION_D3D_CACHE_DESIGN_ID && (
          hasVizOverlay || !hasVizGpu || !hasD3dInterop
        );
      const invalidFullDcompProof = expectedMode === 'full_fusion' &&
        proof?.designId === E2_FULL_FUSION_DCOMP_DESIGN_ID && (
          !hasVizOverlay && !hasD3dInterop
        );
      const invalidSavedCounters =
        (proof?.malformedProofLines !== undefined && proof.malformedProofLines !== 0) ||
        (proof?.duplicateProofFields !== undefined && proof.duplicateProofFields !== 0) ||
        (proof?.matchedLines !== undefined && (!Number.isSafeInteger(proof.matchedLines) || proof.matchedLines <= 0)) ||
        (proof?.reason !== undefined && proof.reason !== null);
      if (!proof || proof.verified !== true || proof.mode !== expectedMode ||
          (proof.arm != null && proof.arm !== arm) ||
          typeof proof.designId !== 'string' || !proof.designId.trim() ||
          !VALID_ZERO_COPY_ROUTES.has(proof.runtimeRoute) ||
          proof.skiaStagingFallback !== 0 ||
          !Number.isSafeInteger(proof.framesFused) || proof.framesFused <= 0 ||
          missingSplitStageCounts || unexpectedAlphaStages ||
          invalidFullD3dCacheProof || invalidFullDcompProof ||
          invalidSavedCounters) {
        blockers.push(`missing_or_invalid_fusion_proof:${arm}`);
      }
    } else if (rec.fusionProof !== undefined && rec.fusionProof !== null) {
      if (!isCleanUnfusedProof(rec.fusionProof)) {
        blockers.push(`contradictory_fusion_proof_on_unfused_arm:${arm}`);
      }
    }
  }

  const doeFullDesignId = armReceipts.doe_full_fusion?.fusionProof?.designId ?? null;
  const dawnFullDesignId = armReceipts.dawn_full_fusion?.fusionProof?.designId ?? null;
  if (doeFullDesignId && dawnFullDesignId && doeFullDesignId !== dawnFullDesignId) {
    blockers.push(`same_design_id_mismatch:doe=${doeFullDesignId}:dawn=${dawnFullDesignId}`);
  }

  const armSummaries = {};
  for (const arm of E2_PREREGISTERED_ARMS) {
    const rec = armReceipts[arm];
    if (!rec) continue;
    const frames = rec.controls?.frameTiming?.completeFrameMs ?? [];
    armSummaries[arm] = {
      passed: Boolean(rec.passed),
      gpuCompositingAfterGoto: rec.compositorEnvironment?.gpuCompositingAfterGoto ?? null,
      skiaBackendTypeAfterGoto: rec.compositorEnvironment?.skiaBackendTypeAfterGoto ?? null,
      sampleCount: frames.length,
      completeFrameP50Ms: percentile(frames, 0.5),
      completeFrameP95Ms: percentile(frames, 0.95),
      opaqueAlphaOraclePassed: Boolean(rec.controls?.oracles?.opaqueAlphaPassed),
      premulAlphaOraclePassed: Boolean(rec.controls?.oracles?.premulAlphaPassed),
      crossOriginOraclePassed: Boolean(rec.controls?.oracles?.crossOriginPassed),
      threadStressOraclePassed: Boolean(rec.controls?.oracles?.threadStressPassed),
      bypassRpdqCount: rec.traceSummary?.bypassRpdqCount ?? null,
      drawRenderPassCount: rec.traceSummary?.drawRenderPassCount ?? null,
    };
  }

  // Pick best unfused arm independently for p50 and p95 (strictest possible unfused baseline).
  const pickBestUnfused = statKey => {
    let bestArm = null;
    let bestVal = Number.POSITIVE_INFINITY;
    for (const arm of E2_UNFUSED_ARMS) {
      const val = armSummaries[arm]?.[statKey];
      if (typeof val === 'number' && Number.isFinite(val) && val < bestVal) {
        bestVal = val;
        bestArm = arm;
      }
    }
    return bestArm;
  };

  const bestUnfusedP50Arm = pickBestUnfused('completeFrameP50Ms');
  const bestUnfusedP95Arm = pickBestUnfused('completeFrameP95Ms');
  const doeFullFrames = armReceipts.doe_full_fusion?.controls?.frameTiming?.completeFrameMs ?? [];
  const dawnFullFrames = armReceipts.dawn_full_fusion?.controls?.frameTiming?.completeFrameMs ?? [];
  const doeAlphaFrames = armReceipts.doe_alpha_fusion?.controls?.frameTiming?.completeFrameMs ?? [];
  const doeUnfusedFrames = armReceipts.doe_unfused?.controls?.frameTiming?.completeFrameMs ?? [];
  const dawnBestUnfusedFrames = armReceipts.dawn_best_unfused?.controls?.frameTiming?.completeFrameMs ?? [];

  const comparisons = {
    doeFullVsBestUnfusedP50: bestUnfusedP50Arm
      ? {
          bestUnfusedArm: bestUnfusedP50Arm,
          ...bootstrapRatioCI(
            doeFullFrames,
            armReceipts[bestUnfusedP50Arm]?.controls?.frameTiming?.completeFrameMs ?? [],
            0.5,
            E2_BOOTSTRAP_RESAMPLES,
            E2_BOOTSTRAP_SEED + 1,
          ),
        }
      : null,
    doeFullVsBestUnfusedP95: bestUnfusedP95Arm
      ? {
          bestUnfusedArm: bestUnfusedP95Arm,
          ...bootstrapRatioCI(
            doeFullFrames,
            armReceipts[bestUnfusedP95Arm]?.controls?.frameTiming?.completeFrameMs ?? [],
            0.95,
            E2_BOOTSTRAP_RESAMPLES,
            E2_BOOTSTRAP_SEED + 2,
          ),
        }
      : null,
    dawnSameDesignAttributionP50: bootstrapRatioCI(
      dawnFullFrames, dawnBestUnfusedFrames, 0.5, E2_BOOTSTRAP_RESAMPLES, E2_BOOTSTRAP_SEED + 3,
    ),
    dawnSameDesignAttributionP95: bootstrapRatioCI(
      dawnFullFrames, dawnBestUnfusedFrames, 0.95, E2_BOOTSTRAP_RESAMPLES, E2_BOOTSTRAP_SEED + 4,
    ),
    doeMarginalOverDawnFullP50: bootstrapRatioCI(
      doeFullFrames, dawnFullFrames, 0.5, E2_BOOTSTRAP_RESAMPLES, E2_BOOTSTRAP_SEED + 5,
    ),
    doeMarginalOverDawnFullP95: bootstrapRatioCI(
      doeFullFrames, dawnFullFrames, 0.95, E2_BOOTSTRAP_RESAMPLES, E2_BOOTSTRAP_SEED + 6,
    ),
    doeAlphaOnlyVsDoeUnfusedP50: bootstrapRatioCI(
      doeAlphaFrames, doeUnfusedFrames, 0.5, E2_BOOTSTRAP_RESAMPLES, E2_BOOTSTRAP_SEED + 7,
    ),
    doeFullVsDoeAlphaOnlyP50: bootstrapRatioCI(
      doeFullFrames, doeAlphaFrames, 0.5, E2_BOOTSTRAP_RESAMPLES, E2_BOOTSTRAP_SEED + 8,
    ),
  };

  const p50Gate = comparisons.doeFullVsBestUnfusedP50;
  const p95Gate = comparisons.doeFullVsBestUnfusedP95;
  const meetsP50 = Boolean(p50Gate && p50Gate.ratio <= 1 - E2_PROMOTION_THRESHOLD && p50Gate.ci95[1] < 1.0);
  const meetsP95 = Boolean(p95Gate && p95Gate.ratio <= 1 - E2_PROMOTION_THRESHOLD && p95Gate.ci95[1] < 1.0);

  let promotionStatus;
  if (blockers.length > 0) {
    promotionStatus = 'falsified';
  } else if (diagnosticReasons.length > 0) {
    promotionStatus = 'diagnostic_only';
  } else if (meetsP50 && meetsP95) {
    promotionStatus = 'promoted';
  } else {
    promotionStatus = 'falsified';
    if (!meetsP50) blockers.push(`p50_below_10pct_gate:ratio=${p50Gate?.ratio?.toFixed?.(4) ?? 'null'}`);
    if (!meetsP95) blockers.push(`p95_below_10pct_gate:ratio=${p95Gate?.ratio?.toFixed?.(4) ?? 'null'}`);
  }

  return {
    schemaVersion: 1,
    reportKind: 'u1-e2-preregistered-7arm-evaluation',
    promotionThresholdReduction: E2_PROMOTION_THRESHOLD,
    promotionStatus,
    meetsP50Gate: meetsP50,
    meetsP95Gate: meetsP95,
    blockers,
    diagnosticReasons,
    excludedBatchingOwners: EXCLUDED_BATCHING_OWNERS,
    negativeControlSummary: negativeControl
      ? { passed: Boolean(negativeControl.passed), adapterAvailable: negativeControl.controls?.adapterAvailable ?? null }
      : null,
    armSummaries,
    comparisons,
  };
}

function summarizeTrace(traceEvents) {
  const events = traceEvents ?? [];
  let bypassRpdqCount = 0;
  let drawRenderPassCount = 0;
  let renderSurfaceMax = null;
  const renderSurfaceReasons = {};
  const drawFrameMs = [];
  for (const ev of events) {
    const name = ev.name ?? '';
    if ((ev.ph === 'i' || ev.ph === 'I') && name === 'Bypass RPDQ') {
      bypassRpdqCount += 1;
    } else if ((ev.ph === 'i' || ev.ph === 'I') && name === 'RenderSurfaceReasonCount' && ev.args) {
      for (const [k, v] of Object.entries(ev.args)) {
        if (typeof v !== 'number') continue;
        if (k === 'total') {
          renderSurfaceMax = renderSurfaceMax === null ? v : Math.max(renderSurfaceMax, v);
        } else {
          renderSurfaceReasons[k] = Math.max(renderSurfaceReasons[k] ?? 0, v);
        }
      }
    } else if (ev.ph === 'X' && name === 'DirectRenderer::DrawRenderPass') {
      drawRenderPassCount += 1;
    } else if (ev.ph === 'X' && name === 'DirectRenderer::DrawFrame' && typeof ev.dur === 'number') {
      drawFrameMs.push(ev.dur / 1000);
    }
  }
  return {
    bypassRpdqCount,
    drawRenderPassCount,
    renderSurfaceMax,
    renderSurfaceReasons,
    drawFrameCount: drawFrameMs.length,
    drawFrameP50Ms: percentile(drawFrameMs, 0.5),
    drawFrameP95Ms: percentile(drawFrameMs, 0.95),
  };
}

function startStaticServer(htmlBody) {
  return new Promise(resolveServer => {
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.end(htmlBody);
    });
    server.listen(0, '127.0.0.1', () => {
      resolveServer({ server, port: server.address().port });
    });
  });
}

const IFRAME_HTML = `<!doctype html>
<html>
<body style="margin:0;background:#000;">
<canvas id="iframe-canvas" width="64" height="64"></canvas>
<script>
const bounded = async (p, label, ms = 5000) => {
  let t;
  try {
    return await Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Error(label + ' timed out')), ms); })]);
  } finally { clearTimeout(t); }
};
const quadShader = \`
  struct VsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
  @vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
    let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
    let y = f32(i & 2u) * 2.0 - 1.0;
    var o: VsOut;
    o.pos = vec4f(x, y, 0.0, 1.0);
    o.uv = vec2f(x * 0.5 + 0.5, 0.5 - y * 0.5);
    return o;
  }
  @fragment fn fs(in: VsOut) -> @location(0) vec4f {
    if (in.uv.y < 0.5) {
      return select(vec4f(1.0, 0.0, 1.0, 1.0), vec4f(0.0, 1.0, 1.0, 1.0), in.uv.x < 0.5);
    }
    return select(vec4f(1.0, 0.0, 0.0, 1.0), vec4f(1.0, 1.0, 1.0, 1.0), in.uv.x < 0.5);
  }
\`;
let iframeDevice = null;
let iframeCtx = null;
let iframePipe = null;
const sampleDataUrl = async (canvas) => {
  const url = canvas.toDataURL('image/png');
  const img = new Image();
  img.src = url;
  await bounded(img.decode(), 'iframe img.decode');
  const s = document.createElement('canvas');
  s.width = canvas.width; s.height = canvas.height;
  const c2 = s.getContext('2d', { willReadFrequently: true });
  c2.drawImage(img, 0, 0);
  const d = c2.getImageData(0, 0, s.width, s.height).data;
  const px = (x, y) => { const o = (y * s.width + x) * 4; return [d[o], d[o+1], d[o+2], d[o+3]]; };
  return { tl: px(16, 16), tr: px(48, 16), bl: px(16, 48), br: px(48, 48) };
};
const renderAndRead = async () => {
  const canvas = document.getElementById('iframe-canvas');
  const tex = iframeCtx.getCurrentTexture();
  const enc = iframeDevice.createCommandEncoder();
  const pass = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
  pass.setPipeline(iframePipe);
  pass.draw(3);
  pass.end();
  iframeDevice.queue.submit([enc.finish()]);
  const pixels = await sampleDataUrl(canvas);
  await bounded(iframeDevice.queue.onSubmittedWorkDone(), 'iframe onSubmittedWorkDone');
  return pixels;
};
window.addEventListener('message', async (ev) => {
  const { cmd, id } = ev.data || {};
  try {
    if (cmd === 'init') {
      const adapter = await bounded(navigator.gpu.requestAdapter(), 'iframe requestAdapter');
      if (!adapter) throw Error('iframe adapter unavailable');
      iframeDevice = await bounded(adapter.requestDevice(), 'iframe requestDevice');
      const format = navigator.gpu.getPreferredCanvasFormat();
      const canvas = document.getElementById('iframe-canvas');
      iframeCtx = canvas.getContext('webgpu');
      iframeCtx.configure({ device: iframeDevice, format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      const mod = iframeDevice.createShaderModule({ code: quadShader });
      iframePipe = iframeDevice.createRenderPipeline({
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format }] },
      });
      const pixels = await renderAndRead();
      ev.source.postMessage({ id, ok: true, origin: location.origin, format, pixels }, '*');
    } else if (cmd === 'reverify') {
      const pixels = await renderAndRead();
      ev.source.postMessage({ id, ok: true, origin: location.origin, pixels }, '*');
    } else if (cmd === 'destroy') {
      iframeCtx?.unconfigure();
      iframeDevice?.destroy();
      const lost = iframeDevice ? await bounded(iframeDevice.lost, 'iframe device.lost') : null;
      ev.source.postMessage({ id, ok: true, lostReason: lost?.reason ?? null }, '*');
    }
  } catch (err) {
    ev.source.postMessage({ id, ok: false, error: String(err?.message ?? err) }, '*');
  }
});
</script>
</body>
</html>`;

function makeParentHtml(iframeOrigin) {
  return `<!doctype html>
<html>
<head>
<style>
  body { margin: 0; background: rgb(255, 0, 255); height: 2400px; }
  #scene { display: flex; gap: 12px; padding: 12px; }
  #opaque-wrap { background: rgb(255, 0, 255); width: 64px; height: 64px; }
  #premul-wrap {
    background: rgb(0, 0, 255);
    width: 64px; height: 64px;
    opacity: 0.8;
    clip-path: inset(4px round 6px);
    backdrop-filter: blur(2px);
  }
</style>
</head>
<body>
<div id="scene">
  <div id="opaque-wrap"><canvas id="parent-opaque" width="64" height="64"></canvas></div>
  <div id="premul-wrap"><canvas id="parent-premul" width="64" height="64"></canvas></div>
  <canvas id="stress-canvas" width="64" height="64"></canvas>
  <iframe id="xorigin-frame" src="${iframeOrigin}/iframe" width="64" height="64" style="border:0;"></iframe>
</div>
</body>
</html>`;
}

async function runSingleArm(values) {
  assert(values.browser && values.out && values.arm,
    '--browser, --arm, and --out are required in --mode single');
  const validArms = [...E2_PREREGISTERED_ARMS, E2_NEGATIVE_CONTROL_ARM];
  assert(validArms.includes(values.arm), `--arm must be one of ${validArms.join(', ')}`);

  const isDoeArm = ['doe_unfused', 'doe_alpha_fusion', 'doe_full_fusion', E2_NEGATIVE_CONTROL_ARM].includes(values.arm);
  assert(!isDoeArm || values['doe-library'], `--doe-library is required for arm ${values.arm}`);

  const here = dirname(fileURLToPath(import.meta.url));
  const playwrightPkg = values['playwright-package']
    ? resolve(values['playwright-package'])
    : resolve(here, '../package.json');
  const { chromium } = createRequire(playwrightPkg)('playwright-core');

  const out = resolve(values.out);
  await mkdir(out, { recursive: false });
  const browserPath = await realpath(values.browser);
  const headless = values.headless !== 'false';
  const requireGpuCompositing = values['require-gpu-compositing'] !== 'false';
  const timedFrames = Number(values.frames ?? 30);
  const warmupFrames = Number(values.warmup ?? 5);

  const extraArgs = values['chrome-arg'] ? (Array.isArray(values['chrome-arg']) ? values['chrome-arg'] : [values['chrome-arg']]) : [];
  const runtimeArgs = values.arm === 'stock_chromium'
    ? []
    : isDoeArm
      ? ['--use-webgpu-runtime=doe']
      : ['--use-webgpu-runtime=dawn'];

  const fusionArgs = [];
  if (values.arm === 'doe_alpha_fusion' &&
      !extraArgs.includes('--enable-doe-e2-alpha-fusion')) {
    fusionArgs.push('--enable-doe-e2-alpha-fusion');
  } else if ((values.arm === 'doe_full_fusion' || values.arm === 'dawn_full_fusion') &&
      !extraArgs.includes('--enable-doe-e2-full-fusion')) {
    fusionArgs.push('--enable-doe-e2-full-fusion');
  }

  const chromeLogPath = resolve(out, 'chromium.log');
  const args = [
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
    '--enable-logging',
    `--log-file=${chromeLogPath}`,
    '--v=0',
    '--vmodule=webgpu_decoder_impl=1',
    ...runtimeArgs,
    ...fusionArgs,
    ...extraArgs,
  ];

  const result = {
    schemaVersion: 1,
    reportKind: 'u1-e2-challenger-arm',
    claimStatus: 'diagnostic',
    arm: values.arm,
    headless,
    requireGpuCompositing,
    expectedVendor: values['expected-vendor'] ?? null,
    fusionScope: {
      isCommandBatchingSeparated: true,
      excludedBatchingOwners: EXCLUDED_BATCHING_OWNERS,
    },
    browserPath,
    args,
    browserSha256: digest(await readFile(browserPath)),
    chromeDllPath: null,
    chromeDllSha256: null,
    harnessSha256: digest(await readFile(fileURLToPath(import.meta.url))),
    passed: false,
  };

  if (values['doe-library']) {
    const libPath = await realpath(values['doe-library']);
    result.library = { path: libPath, sha256: digest(await readFile(libPath)) };
    args.push(`--doe-webgpu-library-path=${libPath}`);
  }
  if (values.arm === E2_NEGATIVE_CONTROL_ARM) {
    args.push('--disable-webgpu-doe');
  }

  let browser;
  let parentSrv;
  let iframeSrv;
  try {
    iframeSrv = await startStaticServer(IFRAME_HTML);
    const iframeOrigin = `http://127.0.0.1:${iframeSrv.port}`;
    parentSrv = await startStaticServer(makeParentHtml(iframeOrigin));
    const parentOrigin = `http://127.0.0.1:${parentSrv.port}`;
    result.origins = { parentOrigin, iframeOrigin };

    browser = await chromium.launch({
      executablePath: browserPath,
      headless,
      chromiumSandbox: true,
      ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
      args,
    });
    result.browserVersion = browser.version();
    const chromeDllCandidate = resolve(dirname(browserPath), result.browserVersion, 'chrome.dll');
    if (existsSync(chromeDllCandidate)) {
      result.chromeDllPath = chromeDllCandidate;
      result.chromeDllSha256 = digest(await readFile(chromeDllCandidate));
    }

    const cdp = await browser.newBrowserCDPSession();
    result.actualCommandLine = await cdp.send('Browser.getBrowserCommandLine');
    result.systemInfoBefore = await cdp.send('SystemInfo.getInfo');

    const gpuDevices = result.systemInfoBefore?.gpu?.devices ?? [];
    const glRenderer = String(result.systemInfoBefore?.gpu?.auxAttributes?.glRenderer ?? '');
    assert(!gpuDevices.some(d => /swiftshader|llvmpipe|software/i.test(JSON.stringify(d))),
      'Software GPU device rejected');
    assert(!/swiftshader|llvmpipe|software|microsoft basic render|warp/i.test(glRenderer),
      `Software GL renderer rejected: ${glRenderer}`);
    if (gpuDevices.length > 0) {
      assert.notEqual(gpuDevices[0].vendorId, 0x1414, 'Primary WARP adapter rejected');
    }

    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.goto(`${parentOrigin}/`, { waitUntil: 'load', timeout: 60000 });

    const sysAfter = await cdp.send('SystemInfo.getInfo');
    result.compositorEnvironment = {
      gpuCompositingBeforeGoto: result.systemInfoBefore?.gpu?.featureStatus?.gpu_compositing ?? null,
      gpuCompositingAfterGoto: sysAfter?.gpu?.featureStatus?.gpu_compositing ?? null,
      skiaBackendTypeAfterGoto: sysAfter?.gpu?.auxAttributes?.skiaBackendType ?? null,
      processCrashCountBeforeGoto: result.systemInfoBefore?.gpu?.auxAttributes?.processCrashCount ?? null,
      processCrashCountAfterGoto: sysAfter?.gpu?.auxAttributes?.processCrashCount ?? null,
    };
    const gpuCompositingActive = result.compositorEnvironment.gpuCompositingAfterGoto === 'enabled';
    if (requireGpuCompositing) {
      assert.equal(gpuCompositingActive, true,
        `requireGpuCompositing failed: gpuCompositingAfterGoto=${result.compositorEnvironment.gpuCompositingAfterGoto} (crashes=${result.compositorEnvironment.processCrashCountAfterGoto})`);
    }

    const captureProviderProof = async () => {
      const procResp = await cdp.send('SystemInfo.getProcessInfo');
      const gpuProc = (procResp?.processInfo ?? []).find(p => String(p.type).toLowerCase() === 'gpu');
      return inspectGpuProcessProviderProof(gpuProc?.id ?? null, {
        expectedLibraryPath: result.library?.path ?? null,
      });
    };

    if (values.arm === E2_NEGATIVE_CONTROL_ARM) {
      result.controls = await page.evaluate(async () => {
        const webgpuAvailable = Boolean(navigator.gpu);
        const adapter = webgpuAvailable ? await navigator.gpu.requestAdapter() : null;
        return { webgpuAvailable, adapterAvailable: Boolean(adapter) };
      });
      result.providerProof = await captureProviderProof();
      assert.equal(result.controls.webgpuAvailable, true);
      assert.equal(result.controls.adapterAvailable, false,
        '--disable-webgpu-doe must fail closed without falling back to Dawn');
      assert.equal(result.providerProof.measured, true,
        `GPU-process provider inspection failed: ${result.providerProof.error ?? 'unknown'}`);
      assert.equal(result.providerProof.doeRuntimeMapped, false,
        '--disable-webgpu-doe must not map Doe runtime library in GPU process');
      result.pageErrors = pageErrors;
      result.passed = true;
    } else {
      const traceCategories = 'gpu,cc,viz,benchmark,blink,blink_style,devtools.timeline,disabled-by-default-gpu.service,disabled-by-default-viz.quads';
      const traceComplete = new Promise(r => cdp.once('Tracing.tracingComplete', r));
      await cdp.send('Tracing.start', { categories: traceCategories, transferMode: 'ReturnAsStream' });

      result.controls = await page.evaluate(async ({ warmupFrames, timedFrames }) => {
        const bounded = async (p, label, ms = 5000) => {
          let t;
          try {
            return await Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Error(`${label} timed out`)), ms); })]);
          } finally { clearTimeout(t); }
        };
        const nextFrame = () => bounded(new Promise(r => requestAnimationFrame(r)), 'requestAnimationFrame');
        const askIframe = cmd => bounded(new Promise((resolveMsg, rejectMsg) => {
          const id = `${cmd}-${Math.random().toString(36).slice(2)}`;
          const frame = document.getElementById('xorigin-frame');
          const handler = ev => {
            if (ev.data?.id !== id) return;
            window.removeEventListener('message', handler);
            if (ev.data.ok) resolveMsg(ev.data);
            else rejectMsg(Error(ev.data.error || 'iframe error'));
          };
          window.addEventListener('message', handler);
          frame.contentWindow.postMessage({ cmd, id }, '*');
        }), `iframe:${cmd}`);

        const sampleDataUrl = async canvas => {
          const url = canvas.toDataURL('image/png');
          const img = new Image();
          img.src = url;
          await bounded(img.decode(), 'img.decode');
          const s = document.createElement('canvas');
          s.width = canvas.width; s.height = canvas.height;
          const c2 = s.getContext('2d', { willReadFrequently: true });
          c2.drawImage(img, 0, 0);
          const d = c2.getImageData(0, 0, s.width, s.height).data;
          const px = (x, y) => { const o = (y * s.width + x) * 4; return [d[o], d[o + 1], d[o + 2], d[o + 3]]; };
          const x0 = Math.floor(s.width / 4);
          const x1 = Math.floor((s.width * 3) / 4);
          const y0 = Math.floor(s.height / 4);
          const y1 = Math.floor((s.height * 3) / 4);
          return { tl: px(x0, y0), tr: px(x1, y0), bl: px(x0, y1), br: px(x1, y1) };
        };

        const adapter = await bounded(navigator.gpu.requestAdapter(), 'requestAdapter');
        if (!adapter) throw Error('Adapter unavailable');
        const adapterInfo = {
          vendor: adapter.info?.vendor ?? '',
          architecture: adapter.info?.architecture ?? '',
          device: adapter.info?.device ?? '',
          description: adapter.info?.description ?? '',
          isFallbackAdapter: Boolean(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter ?? false),
        };
        const format = navigator.gpu.getPreferredCanvasFormat();
        const device = await bounded(adapter.requestDevice(), 'primary requestDevice');
        const primaryErrors = [];
        device.addEventListener('uncapturederror', e => primaryErrors.push(e.error?.message ?? String(e.error)));

        // Non-unit alpha shader for opaque canvas ClearAlpha falsifier + premultiplied shader for premul oracle.
        const shader = device.createShaderModule({
          code: `
            struct VsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
            @vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
              let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
              let y = f32(i & 2u) * 2.0 - 1.0;
              var o: VsOut;
              o.pos = vec4f(x, y, 0.0, 1.0);
              o.uv = vec2f(x * 0.5 + 0.5, 0.5 - y * 0.5);
              return o;
            }
            // Deliberately emits alpha = 0.0 / 0.25 / 0.5 to falsify skipped ClearAlpha on alphaMode='opaque'!
            @fragment fn fsOpaqueNonUnitAlpha(in: VsOut) -> @location(0) vec4f {
              if (in.uv.y < 0.5) {
                return select(vec4f(0.0, 1.0, 0.0, 0.0), vec4f(1.0, 0.0, 0.0, 0.25), in.uv.x < 0.5);
              }
              return select(vec4f(1.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.5), in.uv.x < 0.5);
            }
            // Premultiplied semi-transparent red (must NOT be clobbered to alpha=255).
            @fragment fn fsPremulSemi(in: VsOut) -> @location(0) vec4f {
              return vec4f(0.5, 0.0, 0.0, 0.5);
            }
          `,
        });

        const opaquePipe = device.createRenderPipeline({
          layout: 'auto',
          vertex: { module: shader, entryPoint: 'vs' },
          fragment: { module: shader, entryPoint: 'fsOpaqueNonUnitAlpha', targets: [{ format }] },
        });
        const premulPipe = device.createRenderPipeline({
          layout: 'auto',
          vertex: { module: shader, entryPoint: 'vs' },
          fragment: { module: shader, entryPoint: 'fsPremulSemi', targets: [{ format }] },
        });

        const opaqueCanvas = document.getElementById('parent-opaque');
        const premulCanvas = document.getElementById('parent-premul');
        const opaqueCtx = opaqueCanvas.getContext('webgpu');
        const premulCtx = premulCanvas.getContext('webgpu');
        opaqueCtx.configure({ device, format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT });
        premulCtx.configure({ device, format, alphaMode: 'premultiplied', usage: GPUTextureUsage.RENDER_ATTACHMENT });

        const drawFramePair = async ({ readback = false } = {}) => {
          const t0 = performance.now();
          const enc = device.createCommandEncoder();
          const p1 = enc.beginRenderPass({
            colorAttachments: [{ view: opaqueCtx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
          });
          p1.setPipeline(opaquePipe); p1.draw(3); p1.end();
          const p2 = enc.beginRenderPass({
            colorAttachments: [{ view: premulCtx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
          });
          p2.setPipeline(premulPipe); p2.draw(3); p2.end();
          device.queue.submit([enc.finish()]);
          let opaquePixels = null;
          let premulPixels = null;
          if (readback) {
            opaquePixels = await sampleDataUrl(opaqueCanvas);
            premulPixels = await sampleDataUrl(premulCanvas);
          }
          await bounded(device.queue.onSubmittedWorkDone(), 'frame pair onSubmittedWorkDone');
          const dtMs = performance.now() - t0;
          return { dtMs, opaquePixels, premulPixels };
        };

        // 1. Alpha oracle check (opaque non-unit alpha MUST become alpha=255; premul MUST keep alpha ~128).
        const alphaCheck = await drawFramePair({ readback: true });

        // 2. Cross-origin iframe independent WebGPU device + canvas verification.
        const iframeInit = await askIframe('init');

        // 3. Concurrent GpuMain + CompositorGpuThread stress (scroll + resize + mid-frame device.destroy()).
        const stressAdapter = await bounded(navigator.gpu.requestAdapter(), 'stress requestAdapter');
        const stressDevice = await bounded(stressAdapter.requestDevice(), 'stress requestDevice');
        const stressCanvas = document.getElementById('stress-canvas');
        const stressCtx = stressCanvas.getContext('webgpu');
        const stressShader = stressDevice.createShaderModule({
          code: `
            @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
              return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
            }
            @fragment fn fs() -> @location(0) vec4f { return vec4f(0.2, 0.8, 0.4, 1.0); }
          `,
        });
        const stressPipe = stressDevice.createRenderPipeline({
          layout: 'auto',
          vertex: { module: stressShader, entryPoint: 'vs' },
          fragment: { module: stressShader, entryPoint: 'fs', targets: [{ format }] },
        });
        const sizes = [[64, 64], [96, 48], [48, 96], [64, 64]];
        for (let i = 0; i < 8; i += 1) {
          const [w, h] = sizes[i % sizes.length];
          stressCanvas.width = w; stressCanvas.height = h;
          stressCtx.configure({ device: stressDevice, format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT });
          window.scrollTo(0, (i % 4) * 120);
          document.getElementById('premul-wrap').style.transform = `translate3d(${i}px, 0, 0)`;
          const enc = stressDevice.createCommandEncoder();
          const pass = enc.beginRenderPass({
            colorAttachments: [{ view: stressCtx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
          });
          pass.setPipeline(stressPipe); pass.draw(3); pass.end();
          stressDevice.queue.submit([enc.finish()]);
          await nextFrame();
        }
        const pendingRead = stressDevice.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const pendingSrc = stressDevice.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        stressDevice.queue.writeBuffer(pendingSrc, 0, new Uint32Array(64).fill(9));
        const finalEnc = stressDevice.createCommandEncoder();
        finalEnc.copyBufferToBuffer(pendingSrc, 0, pendingRead, 0, 256);
        stressDevice.queue.submit([finalEnc.finish()]);
        const pendingMapPromise = pendingRead.mapAsync(GPUMapMode.READ).then(
          () => ({ settled: 'resolved', name: null }),
          err => ({ settled: 'rejected', name: err?.name ?? null }),
        );
        stressDevice.destroy();
        const stressLost = await bounded(stressDevice.lost, 'stressDevice.lost');
        const pendingMapOutcome = await bounded(pendingMapPromise, 'stress pending mapAsync');
        pendingRead.destroy(); pendingSrc.destroy();
        stressCtx.unconfigure();
        window.scrollTo(0, 0);

        // Re-verify parent AND cross-origin iframe survive stressDevice.destroy() uncorrupted.
        const postStressParent = await drawFramePair({ readback: true });
        const iframeReverify = await askIframe('reverify');

        // 4. Timed complete-frame window (warmup + timedFrames across rAF).
        for (let i = 0; i < warmupFrames; i += 1) {
          await nextFrame();
          await drawFramePair();
        }
        const completeFrameMs = [];
        for (let i = 0; i < timedFrames; i += 1) {
          await nextFrame();
          document.getElementById('premul-wrap').style.transform = `translate3d(${i % 4}px, 0, 0)`;
          const frame = await drawFramePair();
          completeFrameMs.push(frame.dtMs);
        }

        const iframeDestroyed = await askIframe('destroy');
        opaqueCtx.unconfigure();
        premulCtx.unconfigure();
        device.destroy();
        const primaryLost = await bounded(device.lost, 'primaryDevice.lost');

        return {
          adapterInfo,
          format,
          parentOrigin: location.origin,
          iframeOrigin: iframeInit.origin,
          alphaCheck,
          postStressParent,
          iframeInit,
          iframeReverify,
          iframeDestroyed,
          stress: {
            lostReason: stressLost.reason,
            pendingMapOutcome,
          },
          primaryLostReason: primaryLost.reason,
          primaryErrors,
          frameTiming: {
            timingSemantics: 'host_submit_to_onSubmittedWorkDone',
            warmupFrames,
            timedFrames,
            completeFrameMs,
          },
        };
      }, { warmupFrames, timedFrames });

      result.providerProof = await captureProviderProof();
      const expectDoeMapped = DOE_EXECUTING_ARMS.has(values.arm);
      assert.equal(result.providerProof.measured, true,
        `GPU-process provider inspection failed: ${result.providerProof.error ?? 'unknown'}`);
      assert.equal(result.providerProof.doeRuntimeMapped, expectDoeMapped,
        `GPU-process provider proof mismatch for ${values.arm}: expected doeRuntimeMapped=${expectDoeMapped}, got ${result.providerProof.doeRuntimeMapped}`);
      if (expectDoeMapped && result.library?.path) {
        assert.equal(result.providerProof.expectedLibraryPathMatched, true,
          `GPU-process mapped Doe library did not match --doe-library=${result.library.path} (mapped=${JSON.stringify(result.providerProof.matchedLibraryPaths)})`);
      }

      await cdp.send('Tracing.end');
      const completed = await traceComplete;
      const chunks = [];
      for (;;) {
        const part = await cdp.send('IO.read', { handle: completed.stream });
        chunks.push(part.base64Encoded ? Buffer.from(part.data, 'base64') : Buffer.from(part.data));
        if (part.eof) break;
      }
      await cdp.send('IO.close', { handle: completed.stream });
      const traceBytes = Buffer.concat(chunks);
      const tracePath = resolve(out, 'trace.json');
      await writeFile(tracePath, traceBytes);
      result.traceSummary = {
        path: tracePath,
        sha256: digest(traceBytes),
        dataLossOccurred: Boolean(completed.dataLossOccurred),
        ...summarizeTrace(JSON.parse(traceBytes.toString('utf8')).traceEvents),
      };

      const { adapterInfo, alphaCheck, postStressParent, iframeInit, iframeReverify, stress, primaryErrors, parentOrigin: pOrig, iframeOrigin: iOrig } = result.controls;
      assert.equal(adapterInfo.isFallbackAdapter, false, 'Fallback WebGPU adapter rejected');
      assert(!/(swiftshader|llvmpipe|software|warp|basic render|microsoft)/i.test(JSON.stringify(adapterInfo)),
        `Software adapter rejected: ${JSON.stringify(adapterInfo)}`);
      if (values['expected-vendor']) {
        assert.equal(adapterInfo.vendor.toLowerCase(), values['expected-vendor'].toLowerCase(),
          `Expected vendor ${values['expected-vendor']}, got ${adapterInfo.vendor}`);
      }
      assert.notEqual(pOrig, iOrig, 'Parent and iframe must have distinct origins');
      assert.deepEqual(primaryErrors, [], `Primary device errors: ${JSON.stringify(primaryErrors)}`);
      assert.deepEqual(pageErrors, [], `Page errors: ${JSON.stringify(pageErrors)}`);

      // Opaque ClearAlpha oracle: alpha MUST be 255 despite shader emitting a=0.0/0.25/0.5!
      assert.deepEqual(alphaCheck.opaquePixels, EXPECTED_OPAQUE_QUADS, 'Opaque ClearAlpha oracle failed');
      assert.deepEqual(postStressParent.opaquePixels, EXPECTED_OPAQUE_QUADS, 'Post-stress opaque oracle failed');

      // Premultiplied oracle: alpha MUST remain semi-transparent (~128, definitely not 0 or 255).
      const premulAlpha = alphaCheck.premulPixels.tl[3];
      assert(premulAlpha >= 120 && premulAlpha <= 136,
        `Premultiplied alpha oracle failed: expected ~128, got ${JSON.stringify(alphaCheck.premulPixels.tl)}`);

      // Cross-origin iframe oracle before and after stressDevice.destroy().
      assert.deepEqual(iframeInit.pixels, EXPECTED_IFRAME_QUADS, 'Cross-origin iframe initial oracle failed');
      assert.deepEqual(iframeReverify.pixels, EXPECTED_IFRAME_QUADS, 'Cross-origin iframe post-stress oracle failed');

      // Thread/lifecycle stress oracle.
      assert.equal(stress.lostReason, 'destroyed');
      assert.equal(stress.pendingMapOutcome.settled, 'rejected');
      assert.equal(result.controls.primaryLostReason, 'destroyed');

      result.controls.oracles = {
        opaqueAlphaPassed: true,
        premulAlphaPassed: true,
        crossOriginPassed: true,
        threadStressPassed: true,
      };
      result.controls.frameTiming.p50Ms = percentile(result.controls.frameTiming.completeFrameMs, 0.5);
      result.controls.frameTiming.p95Ms = percentile(result.controls.frameTiming.completeFrameMs, 0.95);
      result.pageErrors = pageErrors;
      result.passed = true;
    }
  } catch (error) {
    result.failure = { message: error.message, stack: error.stack };
    process.exitCode = 1;
  } finally {
    await browser?.close();
    parentSrv?.server.close();
    iframeSrv?.server.close();
    result.browserClosed = browser ? !browser.isConnected() : null;
    if (existsSync(chromeLogPath)) {
      const logBytes = await readFile(chromeLogPath);
      const logText = logBytes.toString('utf8');
      result.runtimeLog = {
        path: chromeLogPath,
        exists: true,
        bytes: logBytes.length,
        lines: logText ? logText.split(/\r?\n/).length : 0,
        sha256: digest(logBytes),
      };
      result.fusionProof = parseFusionProofFromLogs(logText, { expectedArm: values.arm });
    } else {
      result.runtimeLog = {
        path: chromeLogPath,
        exists: false,
        bytes: 0,
        lines: 0,
        sha256: null,
      };
      result.fusionProof = parseFusionProofFromLogs('', { expectedArm: values.arm });
    }
    await writeFile(resolve(out, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({
      arm: values.arm,
      passed: result.passed,
      gpuCompositingAfterGoto: result.compositorEnvironment?.gpuCompositingAfterGoto ?? null,
      doeRuntimeMapped: result.providerProof?.doeRuntimeMapped ?? null,
      fusionProofVerified: result.fusionProof?.verified ?? false,
      out,
      failure: result.failure?.message ?? null,
    }));
  }
}

async function runEvaluate(values) {
  assert(values['receipts-dir'], '--receipts-dir is required in --mode evaluate');
  const dir = resolve(values['receipts-dir']);
  const armReceipts = {};
  for (const arm of E2_PREREGISTERED_ARMS) {
    const file = resolve(dir, arm, 'result.json');
    if (existsSync(file)) armReceipts[arm] = JSON.parse(await readFile(file, 'utf8'));
  }
  const negFile = resolve(dir, E2_NEGATIVE_CONTROL_ARM, 'result.json');
  const negativeControl = existsSync(negFile) ? JSON.parse(await readFile(negFile, 'utf8')) : null;
  const evaluation = evaluateE2Campaign(armReceipts, { negativeControl });
  const outFile = values.out ? resolve(values.out) : resolve(dir, 'e2-evaluation.json');
  await writeFile(outFile, JSON.stringify(evaluation, null, 2) + '\n');
  console.log(JSON.stringify({
    promotionStatus: evaluation.promotionStatus,
    meetsP50Gate: evaluation.meetsP50Gate,
    meetsP95Gate: evaluation.meetsP95Gate,
    blockers: evaluation.blockers,
    diagnosticReasons: evaluation.diagnosticReasons,
    outFile,
  }));
  if (evaluation.promotionStatus === 'falsified') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { values } = parseArgs({
    options: {
      mode: { type: 'string', default: 'single' },
      arm: { type: 'string' },
      browser: { type: 'string' },
      'doe-library': { type: 'string' },
      'playwright-package': { type: 'string' },
      'expected-vendor': { type: 'string' },
      headless: { type: 'string', default: 'true' },
      'require-gpu-compositing': { type: 'string', default: 'true' },
      frames: { type: 'string', default: '30' },
      warmup: { type: 'string', default: '5' },
      'chrome-arg': { type: 'string', multiple: true },
      'receipts-dir': { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (values.mode === 'evaluate') {
    await runEvaluate(values);
  } else if (values.mode === 'single') {
    await runSingleArm(values);
  } else {
    throw Error(`Unknown --mode ${values.mode}; expected single or evaluate`);
  }
}
