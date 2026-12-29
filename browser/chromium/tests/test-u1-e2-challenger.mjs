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
    runtimeRoute: 'zero_copy', framesFused: 120, skiaStagingFallback: 0,
  },
  doe_full_fusion: {
    verified: true, source: 'runtime_log', mode: 'full_fusion', designId: 'e2-full-v1',
    runtimeRoute: 'zero_copy', framesFused: 120, skiaStagingFallback: 0,
  },
  dawn_full_fusion: {
    verified: true, source: 'runtime_log', mode: 'full_fusion', designId: 'e2-full-v1',
    runtimeRoute: 'zero_copy', framesFused: 120, skiaStagingFallback: 0,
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
          runtimeRoute: 'zero_copy', framesFused: 120, skiaStagingFallback: 0,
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
    '[1234:INFO] E2_FUSION_PROOF mode=full_fusion design_id=e2-full-v1 runtime_route=zero_copy frames_fused=35 skia_staging_fallback=0\n',
    { expectedArm: 'doe_full_fusion' },
  );
  assert.equal(kvOk.verified, true);
  assert.equal(kvOk.mode, 'full_fusion');
  assert.equal(kvOk.designId, 'e2-full-v1');
  assert.equal(kvOk.runtimeRoute, 'zero_copy');
  assert.equal(kvOk.framesFused, 35);
  assert.equal(kvOk.skiaStagingFallback, 0);

  const jsonOk = parseFusionProofFromLogs(
    'gpu: E2_FUSION_PROOF {"mode":"alpha_only","designId":"e2-alpha-v1","runtimeRoute":"zero_copy","framesFused":30,"skiaStagingFallback":0}\n',
    { expectedArm: 'doe_alpha_fusion' },
  );
  assert.equal(jsonOk.verified, true);
  assert.equal(jsonOk.mode, 'alpha_only');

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
  }

  const wrongArmLog = parseFusionProofFromLogs(
    'E2_FUSION_PROOF ' + JSON.stringify({
      arm: 'dawn_full_fusion', mode: 'full_fusion', designId: 'e2-full-v1',
      runtimeRoute: 'zero_copy', framesFused: 120, skiaStagingFallback: 0,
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
