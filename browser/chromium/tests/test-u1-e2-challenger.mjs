// Deterministic unit controls for the preregistered 7-arm E2 + U1 challenger evaluator.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  E2_MIN_PROMOTION_SAMPLES,
  E2_PREREGISTERED_ARMS,
  E2_REQUIRED_PROMOTION_TIMING_SEMANTICS,
  evaluateE2Campaign,
  parseFusionProofFromLogs,
  parseProviderModules,
} from './u1-e2-challenger.mjs';

function repeatSeries(base, count = E2_MIN_PROMOTION_SAMPLES) {
  return Array.from({ length: count }, (_, i) => base[i % base.length]);
}

const DEFAULT_FUSION_PROOF = {
  doe_alpha_fusion: {
    verified: true, source: 'runtime_log', mode: 'alpha_only', designId: 'e2-alpha-v1',
    runtimeRoute: 'zero_copy', framesFused: 120, rendererFramesFused: 120,
    vizGpuFramesFused: 120, skiaStagingFallback: 0,
  },
  doe_full_fusion: {
    verified: true, source: 'runtime_log', mode: 'full_fusion', designId: 'e2-full-v1',
    runtimeRoute: 'zero_copy', framesFused: 120, rendererFramesFused: 120,
    vizGpuFramesFused: 120, skiaStagingFallback: 0,
  },
  dawn_full_fusion: {
    verified: true, source: 'runtime_log', mode: 'full_fusion', designId: 'e2-full-v1',
    runtimeRoute: 'zero_copy', framesFused: 120, rendererFramesFused: 120,
    vizGpuFramesFused: 120, skiaStagingFallback: 0,
  },
};

const DOE_EXECUTING_ARMS = new Set(['doe_unfused', 'doe_alpha_fusion', 'doe_full_fusion']);

function makeArmReceipt(arm, completeFrameMs, overrides = {}) {
  const isDoe = DOE_EXECUTING_ARMS.has(arm);
  return {
    arm,
    passed: true,
    compositorEnvironment: { gpuCompositingAfterGoto: 'enabled', skiaBackendTypeAfterGoto: 'GraphiteDawnD3D12' },
    providerProof: {
      measured: true,
      gpuPid: 1234,
      source: 'win32_get_process_modules',
      doeRuntimeMapped: isDoe,
      expectedLibraryPathMatched: isDoe ? true : null,
      error: null,
    },
    fusionScope: { isCommandBatchingSeparated: true },
    ...(DEFAULT_FUSION_PROOF[arm] ? { fusionProof: { ...DEFAULT_FUSION_PROOF[arm] } } : {}),
    controls: {
      oracles: {
        opaqueAlphaPassed: true,
        premulAlphaPassed: true,
        crossOriginPassed: true,
        threadStressPassed: true,
      },
      frameTiming: {
        timingSemantics: E2_REQUIRED_PROMOTION_TIMING_SEMANTICS,
        completeFrameMs,
      },
    },
    traceSummary: { bypassRpdqCount: 10, drawRenderPassCount: 30 },
    ...overrides,
  };
}

const PASSING_NEGATIVE_CONTROL = {
  arm: 'doe_disabled',
  passed: true,
  providerProof: {
    measured: true,
    gpuPid: 1234,
    source: 'win32_get_process_modules',
    doeRuntimeMapped: false,
    expectedLibraryPathMatched: false,
    error: null,
  },
  controls: { webgpuAvailable: true, adapterAvailable: false },
};

function makeSevenArmFixture(timingsByArm, overridesByArm = {}) {
  const receipts = {};
  for (const arm of E2_PREREGISTERED_ARMS) {
    receipts[arm] = makeArmReceipt(arm, timingsByArm[arm], overridesByArm[arm] ?? {});
  }
  return receipts;
}

const PROMOTABLE_TIMINGS = {
  stock_chromium: repeatSeries([12.0, 12.1, 12.2, 12.4, 13.0, 13.2, 14.0, 14.2, 14.5, 15.0]),
  fawn_dawn: repeatSeries([11.5, 11.6, 11.7, 11.9, 12.0, 12.2, 12.8, 13.0, 13.4, 13.8]),
  dawn_best_unfused: repeatSeries([10.0, 10.0, 10.1, 10.1, 10.2, 10.2, 10.5, 10.8, 11.0, 11.2]),
  doe_unfused: repeatSeries([10.2, 10.3, 10.3, 10.4, 10.4, 10.5, 10.9, 11.1, 11.3, 11.5]),
  doe_alpha_fusion: repeatSeries([9.4, 9.4, 9.5, 9.5, 9.6, 9.6, 9.9, 10.1, 10.3, 10.5]),
  doe_full_fusion: repeatSeries([8.0, 8.1, 8.1, 8.2, 8.2, 8.3, 8.6, 8.8, 9.0, 9.2]),
  dawn_full_fusion: repeatSeries([8.8, 8.9, 8.9, 9.0, 9.0, 9.1, 9.4, 9.6, 9.8, 10.0]),
};

test('promotes only when doe_full_fusion beats best unfused by >=10% on both p50 and p95 with valid proof and Dawn attribution', () => {
  const receipts = makeSevenArmFixture(PROMOTABLE_TIMINGS);
  const ev = evaluateE2Campaign(receipts, { negativeControl: PASSING_NEGATIVE_CONTROL });
  assert.equal(ev.promotionStatus, 'promoted');
  assert.equal(ev.meetsP50Gate, true);
  assert.equal(ev.meetsP95Gate, true);
  assert.equal(ev.comparisons.doeFullVsBestUnfusedP50.bestUnfusedArm, 'dawn_best_unfused');
  assert(ev.comparisons.doeFullVsBestUnfusedP50.reductionFraction >= 0.10);
  assert(ev.comparisons.doeFullVsBestUnfusedP95.reductionFraction >= 0.10);
  assert(ev.comparisons.dawnSameDesignAttributionP50.ratio < 1.0);
  assert(ev.comparisons.doeMarginalOverDawnFullP50.ratio < 1.0);
});

test('falsifies and retains negative result when doe_full_fusion gain is < 10%', () => {
  const receipts = makeSevenArmFixture({
    ...PROMOTABLE_TIMINGS,
    doe_full_fusion: repeatSeries([9.4, 9.4, 9.4, 9.5, 9.6]), // ~6% gain only -> must falsify!
    dawn_full_fusion: repeatSeries([9.5, 9.5, 9.5, 9.6, 9.7]),
  });
  const ev = evaluateE2Campaign(receipts, { negativeControl: PASSING_NEGATIVE_CONTROL });
  assert.equal(ev.promotionStatus, 'falsified');
  assert.equal(ev.meetsP50Gate, false);
  assert(ev.blockers.some(b => b.startsWith('p50_below_10pct_gate')));
  assert.equal(ev.armSummaries.doe_full_fusion.completeFrameP50Ms, 9.4);
});

test('blocks false-promotion spoof (mismatched arm identity, missing oracles, no fusionProof, 3 host samples)', () => {
  const spoofed = {};
  for (const arm of E2_PREREGISTERED_ARMS) {
    spoofed[arm] = {
      arm: 'doe_unfused', // Every receipt spoofs doe_unfused!
      passed: true,
      compositorEnvironment: { gpuCompositingAfterGoto: 'enabled' },
      fusionScope: { isCommandBatchingSeparated: true },
      controls: {
        oracles: { opaqueAlphaPassed: false }, // Missing/false oracles!
        frameTiming: {
          timingSemantics: 'host_submit_to_onSubmittedWorkDone',
          completeFrameMs: arm === 'doe_full_fusion' ? [7.0, 7.0, 7.0] : [10.0, 10.0, 10.0],
        },
      },
    };
  }
  const ev = evaluateE2Campaign(spoofed, { negativeControl: PASSING_NEGATIVE_CONTROL });
  assert.equal(ev.promotionStatus, 'falsified');
  assert(ev.blockers.some(b => b.startsWith('mismatched_arm_identity:doe_full_fusion:got_doe_unfused')));
  assert(ev.blockers.some(b => b.startsWith('oracle_not_passed:doe_full_fusion:opaqueAlphaPassed')));
  assert(ev.blockers.some(b => b.startsWith('missing_or_invalid_fusion_proof:doe_full_fusion')));
  assert(ev.diagnosticReasons.some(d => d.startsWith('host_submit_timing_not_compositor_scanout')));
  assert(ev.diagnosticReasons.some(d => d.startsWith('below_promotion_sample_floor')));
});

test('downgrades host_submit_to_onSubmittedWorkDone timing to diagnostic_only (never promoted)', () => {
  const hostOnlyOverrides = {};
  for (const arm of E2_PREREGISTERED_ARMS) {
    hostOnlyOverrides[arm] = {
      controls: {
        oracles: {
          opaqueAlphaPassed: true,
          premulAlphaPassed: true,
          crossOriginPassed: true,
          threadStressPassed: true,
        },
        frameTiming: {
          timingSemantics: 'host_submit_to_onSubmittedWorkDone',
          completeFrameMs: PROMOTABLE_TIMINGS[arm],
        },
      },
    };
  }
  const receipts = makeSevenArmFixture(PROMOTABLE_TIMINGS, hostOnlyOverrides);
  const ev = evaluateE2Campaign(receipts, { negativeControl: PASSING_NEGATIVE_CONTROL });
  assert.equal(ev.promotionStatus, 'diagnostic_only');
  assert(ev.diagnosticReasons.includes('host_submit_timing_not_compositor_scanout:doe_full_fusion'));
});

test('falsifies nonpositive/nonfinite samples, same-design mismatch, batching conflation, and bad negative control', () => {
  const receipts = makeSevenArmFixture(
    {
      ...PROMOTABLE_TIMINGS,
      doe_unfused: [10.0, 0, -1.0, Number.NaN, ...repeatSeries([10.2], 26)],
    },
    {
      doe_full_fusion: {
        fusionScope: { isCommandBatchingSeparated: false },
        fusionProof: {
          verified: true, source: 'runtime_log', mode: 'full_fusion', designId: 'doe-only-v1',
          runtimeRoute: 'zero_copy', framesFused: 120, rendererFramesFused: 120,
          vizGpuFramesFused: 120, skiaStagingFallback: 0,
        },
      },
    },
  );
  const badNeg = { arm: 'doe_disabled', passed: false, controls: { adapterAvailable: true } };
  const ev = evaluateE2Campaign(receipts, { negativeControl: badNeg });
  assert.equal(ev.promotionStatus, 'falsified');
  assert(ev.blockers.includes('fail_closed_negative_control_failed'));
  assert(ev.blockers.includes('command_batching_not_separated:doe_full_fusion'));
  assert(ev.blockers.some(b => b.startsWith('invalid_frame_sample:doe_unfused')));
  assert(ev.blockers.some(b => b.startsWith('same_design_id_mismatch')));
});

test('downgrades to diagnostic_only (never promoted) when gpuCompositingAfterGoto is disabled_software', () => {
  const receipts = makeSevenArmFixture(PROMOTABLE_TIMINGS, {
    doe_full_fusion: { compositorEnvironment: { gpuCompositingAfterGoto: 'disabled_software' } },
  });
  const ev = evaluateE2Campaign(receipts, { negativeControl: PASSING_NEGATIVE_CONTROL });
  assert.equal(ev.promotionStatus, 'diagnostic_only');
  assert(ev.diagnosticReasons.includes('gpu_compositing_not_enabled:doe_full_fusion:disabled_software'));
});

test('parseProviderModules matches exact Doe basenames across win32/darwin/linux and rejects path-substring spoofs', () => {
  const winHit = parseProviderModules({
    platform: 'win32',
    gpuPid: 1234,
    source: 'win32_get_process_modules',
    moduleNames: ['chrome.dll', 'webgpu_doe_c.dll', 'doe_compiler.dll', 'd3d12.dll'],
    modulePaths: ['C:\\app\\chrome.dll', 'C:\\doe\\bin\\webgpu_doe_c.dll', 'C:\\doe\\bin\\doe_compiler.dll'],
    expectedLibraryPath: 'c:/doe/bin/webgpu_doe_c.dll',
  });
  assert.equal(winHit.measured, true);
  assert.equal(winHit.doeRuntimeMapped, true);
  assert.equal(winHit.doeCompilerMapped, true);
  assert.equal(winHit.expectedLibraryPathMatched, true);

  // Directory named webgpu_doe_c.dll or doe must NOT spoof doeRuntimeMapped.
  const winSpoof = parseProviderModules({
    platform: 'win32',
    gpuPid: 1234,
    source: 'win32_get_process_modules',
    moduleNames: ['other.dll'],
    modulePaths: ['C:\\webgpu_doe_c.dll\\other.dll', 'C:\\doe\\fake_webgpu_doe_c.dll'],
    expectedLibraryPath: 'C:\\doe\\webgpu_doe_c.dll',
  });
  assert.equal(winSpoof.measured, true);
  assert.equal(winSpoof.doeRuntimeMapped, false);
  assert.equal(winSpoof.expectedLibraryPathMatched, false);

  const macHit = parseProviderModules({
    platform: 'darwin',
    gpuPid: 2222,
    source: 'darwin_lsof',
    modulePaths: ['/Applications/Chromium.app/Frameworks/libwebgpu_doe_c.dylib', '/tmp/doe/other.dylib'],
    expectedLibraryPath: '/Applications/Chromium.app/Frameworks/libwebgpu_doe_c.dylib',
  });
  assert.equal(macHit.doeRuntimeMapped, true);
  assert.equal(macHit.expectedLibraryPathMatched, true);

  const linuxHit = parseProviderModules({
    platform: 'linux',
    gpuPid: 3333,
    source: 'linux_proc_maps',
    modulePaths: ['/opt/doe/libwebgpu_doe_c.so.1', '/opt/doe/libdoe_compiler.so'],
    expectedLibraryPath: '/opt/doe/libwebgpu_doe_c.so.1',
  });
  assert.equal(linuxHit.doeRuntimeMapped, true);
  assert.equal(linuxHit.doeCompilerMapped, true);
  assert.equal(linuxHit.expectedLibraryPathMatched, true);

  const failedProbe = parseProviderModules({ platform: 'win32', error: 'access denied' });
  assert.equal(failedProbe.measured, false);
  assert.equal(failedProbe.doeRuntimeMapped, null);
  assert.equal(failedProbe.error, 'access denied');

  const emptyInventory = parseProviderModules({ platform: 'win32', gpuPid: 1234, moduleNames: [], modulePaths: [] });
  assert.equal(emptyInventory.measured, false);
  assert.equal(emptyInventory.doeRuntimeMapped, null);
  assert.equal(emptyInventory.error, 'empty_module_inventory');
});

test('parseFusionProofFromLogs requires explicit runtime telemetry and rejects absence, fallback, or conflicts', () => {
  const missing = parseFusionProofFromLogs('[INFO] ordinary chromium log line\n', { expectedArm: 'doe_full_fusion' });
  assert.equal(missing.verified, false);
  assert.equal(missing.reason, 'no_runtime_fusion_proof_emitted');

  const kvOk = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-v1 frames_fused=35\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=full_fusion design_id=e2-full-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n',
    { expectedArm: 'doe_full_fusion' },
  );
  assert.equal(kvOk.verified, true);
  assert.equal(kvOk.mode, 'full_fusion');
  assert.equal(kvOk.designId, 'e2-full-v1');
  assert.equal(kvOk.runtimeRoute, 'zero_copy');
  assert.equal(kvOk.framesFused, 35);
  assert.equal(kvOk.rendererFramesFused, 35);
  assert.equal(kvOk.vizGpuFramesFused, 35);
  assert.equal(kvOk.skiaStagingFallback, 0);

  // Unstaged full_fusion logs must fail closed for both arbitrary design_id and e2-full-fusion-d3d-cache-v1.
  for (const designId of ['e2-full-v1', 'e2-full-fusion-d3d-cache-v1']) {
    const unstagedFull = parseFusionProofFromLogs(
      `[1234:INFO] E2_FUSION_PROOF mode=full_fusion design_id=${designId} runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n`,
      { expectedArm: 'doe_full_fusion' },
    );
    assert.equal(unstagedFull.verified, false, designId);
    assert.equal(unstagedFull.reason, 'missing_renderer_skip_proof', designId);
  }

  const jsonOk = parseFusionProofFromLogs(
    'renderer: E2_FUSION_PROOF {"stage":"renderer_skip","mode":"alpha_only","designId":"e2-alpha-v1","framesFused":32}\n' +
    'gpu: E2_FUSION_PROOF {"stage":"viz_gpu","mode":"alpha_only","designId":"e2-alpha-v1","runtimeRoute":"zero_copy","framesFused":30,"skiaStagingFallback":0}\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(jsonOk.verified, true);
  assert.equal(jsonOk.mode, 'alpha_only');
  assert.equal(jsonOk.runtimeRoute, 'zero_copy');
  assert.equal(jsonOk.framesFused, 30);
  assert.equal(jsonOk.rendererFramesFused, 32);
  assert.equal(jsonOk.vizGpuFramesFused, 30);
  assert.equal(jsonOk.skiaStagingFallback, 0);

  // Split-stage adversarial controls for alpha_only:
  // (a) renderer-only without GPU routing -> REJECT
  const rendererOnly = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(rendererOnly.verified, false);
  assert.equal(rendererOnly.reason, 'missing_gpu_routing_proof');

  // (b) GPU-only without renderer skip -> REJECT
  const gpuOnly = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(gpuOnly.verified, false);
  assert.equal(gpuOnly.reason, 'missing_renderer_skip_proof');

  // (c1) renderer + Viz zero_copy PLUS contradictory gpu_mailbox skia_staging -> REJECT
  const contradictoryGpuMailbox = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=gpu_mailbox mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=skia_staging frames_fused=0 skia_staging_fallback=1\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(contradictoryGpuMailbox.verified, false);
  assert(contradictoryGpuMailbox.reason.startsWith('skia_staging_fallback_detected'));

  // (c2) renderer + Viz zero_copy PLUS raw AssociateMailboxUsingSkiaFallback log line -> REJECT
  const contradictoryRawFallback = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n' +
    '[5678:VERBOSE1:webgpu_decoder_impl.cc] AssociateMailboxUsingSkiaFallback invoked\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(contradictoryRawFallback.verified, false);
  assert.equal(contradictoryRawFallback.reason, 'skia_staging_fallback_detected:raw_log_signal');

  // (d) matched batched renderer_skip + viz_gpu zero_copy with 0 staging fallback -> PASS
  const splitMatchedOk = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=1\n' +
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=34\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=1 skia_staging_fallback=0\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=32 skia_staging_fallback=0\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(splitMatchedOk.verified, true);
  assert.equal(splitMatchedOk.mode, 'alpha_only');
  assert.equal(splitMatchedOk.designId, 'e2-alpha-force-rgbx-v1');
  assert.equal(splitMatchedOk.runtimeRoute, 'zero_copy');
  assert.equal(splitMatchedOk.framesFused, 33);
  assert.equal(splitMatchedOk.rendererFramesFused, 35);
  assert.equal(splitMatchedOk.vizGpuFramesFused, 33);
  assert.equal(splitMatchedOk.skiaStagingFallback, 0);

  // (e) unknown runtime_route must fail closed (whitelist zero_copy only)
  const unknownRoute = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=custom_fast frames_fused=35 skia_staging_fallback=0\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(unknownRoute.verified, false);
  assert(unknownRoute.reason.startsWith('invalid_or_fallback_runtime_route'));

  // (f) truncated stage=gpu_mailbox record missing route/fallback must fail closed
  const truncatedGpuMailbox = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=gpu_mailbox mode=alpha_only\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(truncatedGpuMailbox.verified, false);
  assert.equal(truncatedGpuMailbox.reason, 'invalid_or_fallback_gpu_mailbox_proof');

  // (g) failed texture access / promise fallback / recording insert raw log lines must fail closed
  for (const failureLine of [
    '[5678:ERROR:skia_output_surface_impl.cc] Failed to create the promise sk image\n',
    '[5678:ERROR:image_context_impl.cc] Failed to create fallback graphite backend texture\n',
    '[5678:ERROR:image_context_impl.cc] Failed to fulfill the promise texture - SharedImage mailbox not found\n',
    '[5678:ERROR:image_context_impl.cc] CreateFallbackImage substituted fallback texture\n',
    '[5678:ERROR:skia_output_surface_impl_on_gpu.cc] Failed to insert recording\n',
  ]) {
    const failedAccess = parseFusionProofFromLogs(
      '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n' +
      '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n' +
      failureLine,
      { expectedArm: 'doe_alpha_fusion' },
    );
    assert.equal(failedAccess.verified, false, failureLine);
    assert.equal(failedAccess.reason, 'skia_staging_fallback_detected:raw_log_signal', failureLine);
  }

  // (h) renderer_skip asserting GPU-only fields must fail closed
  const rendererWithGpuClaim = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(rendererWithGpuClaim.verified, false);
  assert.equal(rendererWithGpuClaim.reason, 'unexpected_gpu_fields_on_renderer_stage');

  // (i) missing mode on any single stage record must fail closed
  const missingModeOnStage = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(missingModeOnStage.verified, false);
  assert.equal(missingModeOnStage.reason, 'invalid_or_conflicting_mode:missing');

  // (j) missing design_id on any single stage record must fail closed
  const missingDesignIdOnStage = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only frames_fused=35\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(missingDesignIdOnStage.verified, false);
  assert.equal(missingDesignIdOnStage.reason, 'invalid_or_conflicting_design_id:missing');

  // (k) malformed proof lines (truncated JSON, empty payload, non-k=v token, non-numeric count) must fail closed
  const validPairPrefix =
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n';

  for (const badLine of [
    '[5678:INFO] E2_FUSION_PROOF {"stage":"gpu_mailbox"\n',
    '[5678:INFO] E2_FUSION_PROOF   \n',
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=abc skia_staging_fallback=0\n',
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu garbage_token mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=1 skia_staging_fallback=0\n',
  ]) {
    const malformed = parseFusionProofFromLogs(validPairPrefix + badLine, { expectedArm: 'doe_alpha_fusion' });
    assert.equal(malformed.verified, false, badLine);
    assert.equal(malformed.reason, 'malformed_fusion_proof_line', badLine);
  }

  // (l) duplicate keys & alias collisions in k=v and JSON must fail closed
  for (const dupLine of [
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=skia_staging runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n',
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=1 skia_staging_fallback=0\n',
    '[5678:INFO] E2_FUSION_PROOF {"stage":"viz_gpu","mode":"alpha_only","designId":"e2-alpha-force-rgbx-v1","runtimeRoute":"skia_staging","runtimeRoute":"zero_copy","framesFused":35,"skiaStagingFallback":0}\n',
    '[5678:INFO] E2_FUSION_PROOF {"stage":"viz_gpu","mode":"alpha_only","designId":"e2-alpha-force-rgbx-v1","runtime_route":"skia_staging","runtimeRoute":"zero_copy","framesFused":35,"skiaStagingFallback":0}\n',
  ]) {
    const dup = parseFusionProofFromLogs(
      '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n' + dupLine,
      { expectedArm: 'doe_alpha_fusion' },
    );
    assert.equal(dup.verified, false, dupLine);
    assert.equal(dup.reason, 'duplicate_fusion_proof_field', dupLine);
  }

  // (m) unsafe integers (> MAX_SAFE_INTEGER) and overflowing sums must fail closed
  const unsafeKv = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=9007199254740992\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=1 skia_staging_fallback=0\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(unsafeKv.verified, false);
  assert.equal(unsafeKv.reason, 'malformed_fusion_proof_line');

  const unsafeJson = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF {"stage":"renderer_skip","mode":"alpha_only","designId":"e2-alpha-force-rgbx-v1","framesFused":9007199254740992}\n' +
    '[5678:INFO] E2_FUSION_PROOF {"stage":"viz_gpu","mode":"alpha_only","designId":"e2-alpha-force-rgbx-v1","runtimeRoute":"zero_copy","framesFused":1,"skiaStagingFallback":0}\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(unsafeJson.verified, false);
  assert.equal(unsafeJson.reason, 'malformed_fusion_proof_line');

  const overflowSum = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=9007199254740990\n' +
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=10\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=10 skia_staging_fallback=0\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(overflowSum.verified, false);
  assert.equal(overflowSum.reason, 'unsafe_or_overflowing_fusion_count:renderer_skip');

  // (n) negative frames_fused on stage=gpu_mailbox must fail closed globally
  const negativeGpuMailboxFrames = parseFusionProofFromLogs(
    '[1234:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=35\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n' +
    '[5678:INFO] E2_FUSION_PROOF stage=gpu_mailbox mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy skia_staging_fallback=0 frames_fused=-1\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(negativeGpuMailboxFrames.verified, false);
  assert.equal(negativeGpuMailboxFrames.reason, 'invalid_or_negative_frames_fused');

  const stagingFallback = parseFusionProofFromLogs(
    'E2_FUSION_PROOF mode=full_fusion design_id=e2-full-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=1\n',
    { expectedArm: 'doe_full_fusion' },
  );
  assert.equal(stagingFallback.verified, false);
  assert(stagingFallback.reason.startsWith('skia_staging_fallback_detected'));

  const wrongMode = parseFusionProofFromLogs(
    'E2_FUSION_PROOF mode=alpha_only design_id=e2-alpha-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n',
    { expectedArm: 'doe_full_fusion' },
  );
  assert.equal(wrongMode.verified, false);
  assert(wrongMode.reason.startsWith('mode_mismatch'));

  const jsConsoleSpoof = parseFusionProofFromLogs(
    '[1234:5678:1229/042000.000:INFO:CONSOLE(12)] "E2_FUSION_PROOF mode=full_fusion design_id=e2-full-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0", source: http://127.0.0.1/ (12)\n',
    { expectedArm: 'doe_full_fusion' },
  );
  assert.equal(jsConsoleSpoof.verified, false);
  assert.equal(jsConsoleSpoof.reason, 'no_runtime_fusion_proof_emitted');
});

test('evaluateE2Campaign falsifies unmeasured providerProof, mismatched library path, or unfused log fusionProof', () => {
  const receipts = makeSevenArmFixture(PROMOTABLE_TIMINGS, {
    doe_unfused: {
      providerProof: parseProviderModules({
        platform: 'win32',
        moduleNames: ['webgpu_doe_c.dll'],
        modulePaths: ['C:\\wrong\\webgpu_doe_c.dll'],
        expectedLibraryPath: 'C:\\expected\\webgpu_doe_c.dll',
      }),
    },
    doe_full_fusion: {
      fusionProof: parseFusionProofFromLogs('no fusion telemetry here', { expectedArm: 'doe_full_fusion' }),
    },
  });
  const unmeasuredNeg = {
    ...PASSING_NEGATIVE_CONTROL,
    providerProof: parseProviderModules({ platform: 'win32', error: 'pid exited' }),
  };
  const ev = evaluateE2Campaign(receipts, { negativeControl: unmeasuredNeg });
  assert.equal(ev.promotionStatus, 'falsified');
  assert(ev.blockers.includes('fail_closed_negative_control_failed'));
  assert(ev.blockers.some(b => b.startsWith('provider_proof_mismatch:doe_unfused')));
  assert(ev.blockers.includes('missing_or_invalid_fusion_proof:doe_full_fusion'));
});

test('evaluateE2Campaign falsifies any single omitted measured field across providerProof and fusionProof', () => {
  const cases = [
    ['missing_measured_candidate', (f) => { delete f.doe_full_fusion.providerProof.measured; }],
    ['missing_measured_negative', (_f, n) => { delete n.providerProof.measured; }],
    ['null_path_match_doe', (f) => { f.doe_full_fusion.providerProof.expectedLibraryPathMatched = null; }],
    ['missing_framesFused', (f) => { delete f.doe_full_fusion.fusionProof.framesFused; }],
    ['missing_skiaStagingFallback', (f) => { delete f.doe_full_fusion.fusionProof.skiaStagingFallback; }],
    ['unknown_runtimeRoute_full', (f) => { f.doe_full_fusion.fusionProof.runtimeRoute = 'custom_fast'; }],
    ['missing_alpha_rendererFramesFused', (f) => { delete f.doe_alpha_fusion.fusionProof.rendererFramesFused; }],
    ['missing_alpha_vizGpuFramesFused', (f) => { delete f.doe_alpha_fusion.fusionProof.vizGpuFramesFused; }],
    ['inflated_alpha_framesFused', (f) => { f.doe_alpha_fusion.fusionProof.vizGpuFramesFused = 10; }],
    ['alpha_unexpected_d3dInteropCacheHits', (f) => { f.doe_alpha_fusion.fusionProof.d3dInteropCacheHits = 1; }],
    ['alpha_unexpected_vizOverlayFramesFused', (f) => { f.doe_alpha_fusion.fusionProof.vizOverlayFramesFused = 1; }],
    ['missing_full_rendererFramesFused', (f) => { delete f.doe_full_fusion.fusionProof.rendererFramesFused; }],
    ['missing_full_vizGpuFramesFused', (f) => { delete f.doe_full_fusion.fusionProof.vizGpuFramesFused; }],
    ['inflated_full_framesFused', (f) => { f.doe_full_fusion.fusionProof.vizGpuFramesFused = 10; }],
    ['full_nonpositive_d3dInteropCacheHits', (f) => { f.doe_full_fusion.fusionProof.d3dInteropCacheHits = 0; }],
    ['full_nonpositive_vizOverlayFramesFused', (f) => { f.doe_full_fusion.fusionProof.vizOverlayFramesFused = 0; }],
    ['unsafe_integer_framesFused', (f) => { f.doe_full_fusion.fusionProof.framesFused = 9007199254740992; }],
    ['fused_nonzero_malformedProofLines', (f) => { f.doe_full_fusion.fusionProof.malformedProofLines = 1; }],
    ['fused_nonzero_duplicateProofFields', (f) => { f.doe_full_fusion.fusionProof.duplicateProofFields = 1; }],
    ['fused_zero_matchedLines', (f) => { f.doe_full_fusion.fusionProof.matchedLines = 0; }],
    ['fused_nonnull_reason', (f) => { f.doe_full_fusion.fusionProof.reason = 'err'; }],
  ];
  for (const [label, mutate] of cases) {
    const receipts = makeSevenArmFixture(PROMOTABLE_TIMINGS);
    const neg = structuredClone(PASSING_NEGATIVE_CONTROL);
    mutate(receipts, neg);
    const ev = evaluateE2Campaign(receipts, { negativeControl: neg });
    assert.equal(ev.promotionStatus, 'falsified', `expected falsified for ${label}`);
    assert(ev.blockers.length > 0, `expected blockers for ${label}`);
  }
});

test('evaluateE2Campaign falsifies contradictory fusionProof on unfused control arms and mismatched arm telemetry', () => {
  for (const controlArm of ['doe_unfused', 'dawn_best_unfused']) {
    const receipts = makeSevenArmFixture(PROMOTABLE_TIMINGS);
    receipts[controlArm].fusionProof = { ...receipts.doe_full_fusion.fusionProof };
    const ev = evaluateE2Campaign(receipts, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) });
    assert.equal(ev.promotionStatus, 'falsified');
    assert(ev.blockers.includes(`contradictory_fusion_proof_on_unfused_arm:${controlArm}`));

    // Truncated/malformed proof emitted on an unfused control arm must also falsify.
    const truncatedReceipts = makeSevenArmFixture(PROMOTABLE_TIMINGS);
    truncatedReceipts[controlArm].fusionProof = parseFusionProofFromLogs(
      '[5678:INFO] E2_FUSION_PROOF {"stage":"gpu_mailbox"\n',
      { expectedArm: controlArm },
    );
    const evTrunc = evaluateE2Campaign(truncatedReceipts, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) });
    assert.equal(evTrunc.promotionStatus, 'falsified');
    assert(evTrunc.blockers.includes(`contradictory_fusion_proof_on_unfused_arm:${controlArm}`));

    // Negative / unsafe / non-clean saved receipt fields on unfused control arms must also falsify.
    for (const badUnfused of [
      { verified: false, mode: null, framesFused: -1, matchedLines: 0, reason: 'no_runtime_fusion_proof_emitted' },
      { verified: false, mode: null, framesFused: 0, matchedLines: 9007199254740992, reason: 'no_runtime_fusion_proof_emitted' },
      { verified: false, mode: null, framesFused: 0, matchedLines: 0, malformedProofLines: -1, reason: 'no_runtime_fusion_proof_emitted' },
    ]) {
      const badRecs = makeSevenArmFixture(PROMOTABLE_TIMINGS);
      badRecs[controlArm].fusionProof = badUnfused;
      const evBad = evaluateE2Campaign(badRecs, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) });
      assert.equal(evBad.promotionStatus, 'falsified');
      assert(evBad.blockers.includes(`contradictory_fusion_proof_on_unfused_arm:${controlArm}`));
    }
  }

  const wrongArmLog = parseFusionProofFromLogs(
    'E2_FUSION_PROOF ' + JSON.stringify({
      stage: 'renderer_skip', arm: 'dawn_full_fusion', mode: 'full_fusion',
      designId: 'e2-full-v1', framesFused: 120,
    }) + '\n' +
    'E2_FUSION_PROOF ' + JSON.stringify({
      stage: 'viz_gpu', arm: 'dawn_full_fusion', mode: 'full_fusion',
      designId: 'e2-full-v1', runtimeRoute: 'zero_copy', framesFused: 120, skiaStagingFallback: 0,
    }),
    { expectedArm: 'doe_full_fusion' },
  );
  assert.equal(wrongArmLog.verified, false);
  assert(wrongArmLog.reason.startsWith('arm_mismatch'));

  const receipts = makeSevenArmFixture(PROMOTABLE_TIMINGS);
  receipts.doe_full_fusion.fusionProof = wrongArmLog;
  const ev = evaluateE2Campaign(receipts, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) });
  assert.equal(ev.promotionStatus, 'falsified');
  assert(ev.blockers.includes('missing_or_invalid_fusion_proof:doe_full_fusion'));
});

test('parseFusionProofFromLogs and evaluateE2Campaign enforce d3d_interop proof for e2-full-fusion-d3d-cache-v1', () => {
  const validFullLog = [
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 frames_fused=1',
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 frames_fused=16',
    '[222:INFO] E2_FUSION_PROOF stage=viz_gpu mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 runtime_route=zero_copy frames_fused=1 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=viz_gpu mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=d3d_interop mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 runtime_route=zero_copy frames_fused=1 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=d3d_interop mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
  ].join('\n');
  const parsed = parseFusionProofFromLogs(validFullLog, { expectedArm: 'doe_full_fusion' });
  assert.equal(parsed.verified, true);
  assert.equal(parsed.mode, 'full_fusion');
  assert.equal(parsed.designId, 'e2-full-fusion-d3d-cache-v1');
  assert.equal(parsed.framesFused, 17);
  assert.equal(parsed.rendererFramesFused, 17);
  assert.equal(parsed.vizGpuFramesFused, 17);
  assert.equal(parsed.d3dInteropCacheHits, 17);
  assert.equal(parsed.skiaStagingFallback, 0);

  // Missing stage=d3d_interop for e2-full-fusion-d3d-cache-v1 must fail closed.
  const missingD3dLog = [
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 frames_fused=16',
    '[222:INFO] E2_FUSION_PROOF stage=viz_gpu mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
  ].join('\n');
  const missingD3d = parseFusionProofFromLogs(missingD3dLog, { expectedArm: 'doe_full_fusion' });
  assert.equal(missingD3d.verified, false);
  assert.equal(missingD3d.reason, 'missing_d3d_interop_cache_proof');

  // Zero hits or fallback on stage=d3d_interop must fail closed.
  const zeroD3d = parseFusionProofFromLogs([
    missingD3dLog,
    '[222:INFO] E2_FUSION_PROOF stage=d3d_interop mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 runtime_route=zero_copy frames_fused=0 skia_staging_fallback=0',
  ].join('\n'), { expectedArm: 'doe_full_fusion' });
  assert.equal(zeroD3d.verified, false);
  assert.equal(zeroD3d.reason, 'nonpositive_frames_fused:d3d_interop:0');

  const fallbackD3d = parseFusionProofFromLogs([
    missingD3dLog,
    '[222:INFO] E2_FUSION_PROOF stage=d3d_interop mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 runtime_route=skia_staging frames_fused=1 skia_staging_fallback=1',
  ].join('\n'), { expectedArm: 'doe_full_fusion' });
  assert.equal(fallbackD3d.verified, false);
  assert(fallbackD3d.reason.startsWith('skia_staging_fallback_detected'));

  // Unexpected stage=d3d_interop on alpha_only arm must fail closed.
  const alphaWithD3d = parseFusionProofFromLogs([
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=16',
    '[222:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=d3d_interop mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
  ].join('\n'), { expectedArm: 'doe_alpha_fusion' });
  assert.equal(alphaWithD3d.verified, false);
  assert.equal(alphaWithD3d.reason, 'unexpected_d3d_interop_stage_for_alpha_only');

  // Campaign evaluation promotes with full d3d_interop proof on both doe_full_fusion and dawn_full_fusion.
  const promoReceipts = makeSevenArmFixture(PROMOTABLE_TIMINGS);
  promoReceipts.doe_full_fusion.fusionProof = { ...parsed };
  promoReceipts.dawn_full_fusion.fusionProof = { ...parsed };
  const promoEv = evaluateE2Campaign(promoReceipts, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) });
  assert.equal(promoEv.promotionStatus, 'promoted');

  // Omitting d3dInteropCacheHits on saved e2-full-fusion-d3d-cache-v1 receipt must falsify.
  const strippedReceipts = makeSevenArmFixture(PROMOTABLE_TIMINGS);
  strippedReceipts.doe_full_fusion.fusionProof = { ...parsed };
  delete strippedReceipts.doe_full_fusion.fusionProof.d3dInteropCacheHits;
  strippedReceipts.dawn_full_fusion.fusionProof = { ...parsed };
  const strippedEv = evaluateE2Campaign(strippedReceipts, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) });
  assert.equal(strippedEv.promotionStatus, 'falsified');
  assert(strippedEv.blockers.includes('missing_or_invalid_fusion_proof:doe_full_fusion'));

  // Unfused control arm carrying d3dInteropCacheHits must falsify.
  const unfusedDirty = makeSevenArmFixture(PROMOTABLE_TIMINGS);
  unfusedDirty.doe_unfused.fusionProof = {
    verified: false,
    framesFused: 0,
    matchedLines: 0,
    malformedProofLines: 0,
    duplicateProofFields: 0,
    d3dInteropCacheHits: 1,
    reason: 'no_runtime_fusion_proof_emitted',
  };
  const dirtyEv = evaluateE2Campaign(unfusedDirty, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) });
  assert.equal(dirtyEv.promotionStatus, 'falsified');
  assert(dirtyEv.blockers.includes('contradictory_fusion_proof_on_unfused_arm:doe_unfused'));
});

test('parseFusionProofFromLogs and evaluateE2Campaign enforce viz_overlay / dcomp-v1 proof semantics', () => {
  // 1. 100% DComp overlay promoted run (viz_gpu=0, d3d_interop=0, viz_overlay>0) -> PASS & PROMOTE.
  const overlayOnlyLog = [
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-dcomp-v1 frames_fused=1',
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-dcomp-v1 frames_fused=16',
    '[222:INFO] E2_FUSION_PROOF stage=viz_overlay mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=1 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=viz_overlay mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
  ].join('\n');
  const overlayOnly = parseFusionProofFromLogs(overlayOnlyLog, { expectedArm: 'doe_full_fusion' });
  assert.equal(overlayOnly.verified, true);
  assert.equal(overlayOnly.designId, 'e2-full-fusion-dcomp-v1');
  assert.equal(overlayOnly.framesFused, 17);
  assert.equal(overlayOnly.rendererFramesFused, 17);
  assert.equal(overlayOnly.vizOverlayFramesFused, 17);
  assert.equal(overlayOnly.vizGpuFramesFused, undefined);
  assert.equal(overlayOnly.d3dInteropCacheHits, undefined);

  const promoOverlayReceipts = makeSevenArmFixture(PROMOTABLE_TIMINGS);
  promoOverlayReceipts.doe_full_fusion.fusionProof = { ...overlayOnly };
  promoOverlayReceipts.dawn_full_fusion.fusionProof = { ...overlayOnly };
  const promoOverlayEv = evaluateE2Campaign(promoOverlayReceipts, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) });
  assert.equal(promoOverlayEv.promotionStatus, 'promoted');

  // 2. Mixed overlay + Graphite fallback run (viz_overlay + viz_gpu + d3d_interop) -> sums display GPU stages.
  const mixedLog = [
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-dcomp-v1 frames_fused=30',
    '[222:INFO] E2_FUSION_PROOF stage=viz_overlay mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=20 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=viz_gpu mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=8 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=d3d_interop mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=8 skia_staging_fallback=0',
  ].join('\n');
  const mixed = parseFusionProofFromLogs(mixedLog, { expectedArm: 'doe_full_fusion' });
  assert.equal(mixed.verified, true);
  assert.equal(mixed.framesFused, 28);
  assert.equal(mixed.rendererFramesFused, 30);
  assert.equal(mixed.vizOverlayFramesFused, 20);
  assert.equal(mixed.vizGpuFramesFused, 8);
  assert.equal(mixed.d3dInteropCacheHits, 8);

  // 3. Fallback-only (Session-0 or occluded) dcomp-v1 run with viz_gpu + d3d_interop (no viz_overlay) -> PASS.
  const fallbackOnlyLog = [
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-dcomp-v1 frames_fused=20',
    '[222:INFO] E2_FUSION_PROOF stage=viz_gpu mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=20 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=d3d_interop mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=18 skia_staging_fallback=0',
  ].join('\n');
  const fallbackOnly = parseFusionProofFromLogs(fallbackOnlyLog, { expectedArm: 'doe_full_fusion' });
  assert.equal(fallbackOnly.verified, true);
  assert.equal(fallbackOnly.framesFused, 20);
  assert.equal(fallbackOnly.vizGpuFramesFused, 20);
  assert.equal(fallbackOnly.d3dInteropCacheHits, 18);

  // 4. dcomp-v1 with ONLY renderer_skip + viz_gpu (NEITHER viz_overlay NOR d3d_interop) -> FAIL CLOSED.
  const noFullFusionWork = parseFusionProofFromLogs([
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-dcomp-v1 frames_fused=20',
    '[222:INFO] E2_FUSION_PROOF stage=viz_gpu mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=20 skia_staging_fallback=0',
  ].join('\n'), { expectedArm: 'doe_full_fusion' });
  assert.equal(noFullFusionWork.verified, false);
  assert.equal(noFullFusionWork.reason, 'missing_full_fusion_dcomp_or_interop_proof');

  // 5. Failed overlay promotion (skia_staging_fallback=1 on stage=viz_overlay) -> FAIL CLOSED.
  const failedOverlay = parseFusionProofFromLogs([
    overlayOnlyLog,
    '[222:INFO] E2_FUSION_PROOF stage=viz_overlay mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=skia_staging frames_fused=0 skia_staging_fallback=1',
  ].join('\n'), { expectedArm: 'doe_full_fusion' });
  assert.equal(failedOverlay.verified, false);
  assert(failedOverlay.reason.startsWith('skia_staging_fallback_detected'));

  // 6. viz_overlay forbidden on alpha_only AND forbidden on legacy e2-full-fusion-d3d-cache-v1.
  const alphaWithOverlay = parseFusionProofFromLogs([
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=alpha_only design_id=e2-alpha-force-rgbx-v1 frames_fused=16',
    '[222:INFO] E2_FUSION_PROOF stage=viz_gpu mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=viz_overlay mode=alpha_only design_id=e2-alpha-force-rgbx-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
  ].join('\n'), { expectedArm: 'doe_alpha_fusion' });
  assert.equal(alphaWithOverlay.verified, false);
  assert.equal(alphaWithOverlay.reason, 'unexpected_viz_overlay_stage_for_alpha_only');

  const legacyWithOverlay = parseFusionProofFromLogs([
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 frames_fused=16',
    '[222:INFO] E2_FUSION_PROOF stage=viz_overlay mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=d3d_interop mode=full_fusion design_id=e2-full-fusion-d3d-cache-v1 runtime_route=zero_copy frames_fused=16 skia_staging_fallback=0',
  ].join('\n'), { expectedArm: 'doe_full_fusion' });
  assert.equal(legacyWithOverlay.verified, false);
  assert.equal(legacyWithOverlay.reason, 'unexpected_viz_overlay_stage_for_d3d_cache_v1');

  // 7. Overflowing vizGpuFramesFused + vizOverlayFramesFused must fail closed in both parser and evaluator.
  const overflowDisplay = parseFusionProofFromLogs([
    '[111:INFO] E2_FUSION_PROOF stage=renderer_skip mode=full_fusion design_id=e2-full-fusion-dcomp-v1 frames_fused=10',
    '[222:INFO] E2_FUSION_PROOF stage=viz_gpu mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=9007199254740990 skia_staging_fallback=0',
    '[222:INFO] E2_FUSION_PROOF stage=viz_overlay mode=full_fusion design_id=e2-full-fusion-dcomp-v1 runtime_route=zero_copy frames_fused=10 skia_staging_fallback=0',
  ].join('\n'), { expectedArm: 'doe_full_fusion' });
  assert.equal(overflowDisplay.verified, false);
  assert.equal(overflowDisplay.reason, 'unsafe_or_overflowing_fusion_count:display_gpu');

  // 8. Saved receipt adversarial checks: dcomp-v1 missing both vizOverlay & d3dInterop, legacy d3d-cache-v1 carrying vizOverlay, unfused carrying vizOverlay.
  const savedMissingBoth = makeSevenArmFixture(PROMOTABLE_TIMINGS);
  savedMissingBoth.doe_full_fusion.fusionProof = {
    verified: true, source: 'runtime_log', mode: 'full_fusion', designId: 'e2-full-fusion-dcomp-v1',
    runtimeRoute: 'zero_copy', framesFused: 20, rendererFramesFused: 20, vizGpuFramesFused: 20, skiaStagingFallback: 0,
  };
  savedMissingBoth.dawn_full_fusion.fusionProof = { ...overlayOnly };
  assert.equal(evaluateE2Campaign(savedMissingBoth, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) }).promotionStatus, 'falsified');

  const savedLegacyWithOverlay = makeSevenArmFixture(PROMOTABLE_TIMINGS);
  savedLegacyWithOverlay.doe_full_fusion.fusionProof = {
    verified: true, source: 'runtime_log', mode: 'full_fusion', designId: 'e2-full-fusion-d3d-cache-v1',
    runtimeRoute: 'zero_copy', framesFused: 20, rendererFramesFused: 20, vizGpuFramesFused: 10,
    vizOverlayFramesFused: 10, d3dInteropCacheHits: 10, skiaStagingFallback: 0,
  };
  savedLegacyWithOverlay.dawn_full_fusion.fusionProof = {
    verified: true, source: 'runtime_log', mode: 'full_fusion', designId: 'e2-full-fusion-d3d-cache-v1',
    runtimeRoute: 'zero_copy', framesFused: 20, rendererFramesFused: 20, vizGpuFramesFused: 20,
    d3dInteropCacheHits: 20, skiaStagingFallback: 0,
  };
  assert.equal(evaluateE2Campaign(savedLegacyWithOverlay, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) }).promotionStatus, 'falsified');

  const savedUnfusedOverlay = makeSevenArmFixture(PROMOTABLE_TIMINGS);
  savedUnfusedOverlay.doe_unfused.fusionProof = {
    verified: false, framesFused: 0, matchedLines: 0, malformedProofLines: 0,
    duplicateProofFields: 0, vizOverlayFramesFused: 1, reason: 'no_runtime_fusion_proof_emitted',
  };
  const evUnf = evaluateE2Campaign(savedUnfusedOverlay, { negativeControl: structuredClone(PASSING_NEGATIVE_CONTROL) });
  assert.equal(evUnf.promotionStatus, 'falsified');
  assert(evUnf.blockers.includes('contradictory_fusion_proof_on_unfused_arm:doe_unfused'));
});
