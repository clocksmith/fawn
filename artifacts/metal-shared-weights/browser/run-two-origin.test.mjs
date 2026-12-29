// Regression tests for two-origin shared-weights verdict evaluation, exit codes, and unconfigured fail-fast.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluateArmVerdict, evaluateRun, hasConfiguredArms, parseSharedUploadStderr } from './run-two-origin.mjs';

const runner = fileURLToPath(new URL('run-two-origin.mjs', import.meta.url));
const trackedReceipt = fileURLToPath(new URL('stock-arms-receipt.json', import.meta.url));
const MIB = 64;
const BYTES = MIB << 20;

function baseCowArm() {
  return {
    name: 'fawn-doe-upload-cow-isolation',
    ending: 'cow-isolation',
    sharedUploads: { listNotReadable: [], firstCount: 1, joinedCount: 1, joinedBytes: BYTES, privateCopyCount: 1, privateCopyBytes: BYTES },
    stepsA: { ok: true, steps: 8 },
    stepsB: { ok: true, steps: 8 },
    probeABefore: { ok: true, wordIndex: 1024, value: 178261318, expected: 178261318 },
    probeBBefore: { ok: true, wordIndex: 1024, value: 178261318, expected: 178261318 },
    mutateA: { ok: true, wordIndex: 1024, value: 0xdeadbeef },
    probeAAfter: { ok: true, wordIndex: 1024, value: 0xdeadbeef, expected: 0xdeadbeef },
    probeBAfter: { ok: true, wordIndex: 1024, value: 178261318, expected: 178261318 },
    stepsAAfterMutate: { ok: true, steps: 16 },
    stepsBAfterMutate: { ok: true, steps: 16 },
    destroyA: { ok: true },
    stepsBAfterADestroyed: { ok: true, steps: 24 },
    runtimeAbiMismatchLogged: false,
    gpuProcessAlive: true,
  };
}

function baseUploadSharingArm(ending = 'destroy-device') {
  return {
    name: 'fawn-doe-upload-sharing',
    ending,
    nativeBeforeSharing: { ok: false, unsupported: true },
    sharedUploads: { listNotReadable: [], firstCount: 1, joinedCount: 1, joinedBytes: BYTES },
    stepsA: { ok: true, steps: 8 },
    stepsB: { ok: true, steps: 8 },
    ...(ending === 'close-tab'
      ? { stepsBAfterAClosed: { ok: true, steps: 16 } }
      : { destroyA: { ok: true }, stepsBAfterADestroyed: { ok: true, steps: 16 } }),
    runtimeAbiMismatchLogged: false,
    gpuProcessAlive: true,
  };
}

function baseAdversarialArm() {
  return {
    name: 'fawn-doe-upload-adversarial-1byte',
    ending: 'adversarial-1byte',
    sharedUploads: { listNotReadable: [], firstCount: 1, joinedCount: 0, joinedBytes: 0 },
    probeA: { ok: true, value: 178261318 },
    probeB: { ok: true, value: 178261319 },
    stepsA: { ok: true, steps: 8 },
    stepsB: { ok: true, steps: 8 },
    destroyA: { ok: true },
    stepsBAfterADestroyed: { ok: true, steps: 16 },
    runtimeAbiMismatchLogged: false,
    gpuProcessAlive: true,
  };
}

function baseCdpSharingOnArm(ending = 'destroy-device') {
  return {
    name: 'fawn-doe-sharing-on',
    ending,
    nativeBeforeSharing: { allocations: 2 },
    nativeAfter: { allocations: 1 },
    nativeAfterAGone: { allocations: 1 },
    stepsA: { ok: true, steps: 8 },
    stepsB: { ok: true, steps: 8 },
    ...(ending === 'close-tab'
      ? { stepsBAfterAClosed: { ok: true, steps: 16 } }
      : { destroyA: { ok: true }, stepsBAfterADestroyed: { ok: true, steps: 16 } }),
    runtimeAbiMismatchLogged: false,
  };
}

test('CoW verdict requires initial stepsA/stepsB and exact matching pre-mutate probes', () => {
  const okArm = baseCowArm();
  evaluateArmVerdict(okArm, MIB);
  assert.equal(okArm.pass, true);
  assert.equal(okArm.verdict.bothCorrectBeforeMutate, true);
  assert.equal(okArm.verdict.bothProbesExactBeforeMutate, true);
  assert.equal(okArm.verdict.aDestroyed, true);

  for (const mutate of [
    (a) => { a.stepsA = { ok: false, reason: 'mismatch' }; },
    (a) => { a.stepsB = { ok: false, reason: 'mismatch' }; },
    (a) => { a.probeABefore = { ok: false, value: 178261318 }; },
    (a) => { a.probeBBefore = { ok: false, value: 178261318 }; },
    (a) => { a.probeABefore.value = 178261319; },
  ]) {
    const arm = baseCowArm();
    mutate(arm);
    evaluateArmVerdict(arm, MIB);
    assert.equal(arm.pass, false);
  }
});

test('all four gated non-close-tab arms reject destroyA.ok !== true while close-tab omits aDestroyed', () => {
  for (const factory of [
    () => baseUploadSharingArm('destroy-device'),
    () => baseAdversarialArm(),
    () => baseCowArm(),
    () => baseCdpSharingOnArm('destroy-device'),
  ]) {
    const good = factory();
    evaluateArmVerdict(good, MIB);
    assert.equal(good.pass, true, `${good.name} baseline should pass`);
    assert.equal(good.verdict.aDestroyed, true);

    const bad = factory();
    bad.destroyA = { ok: false };
    evaluateArmVerdict(bad, MIB);
    assert.equal(bad.pass, false, `${bad.name} must fail when destroyA.ok is false`);
    assert.equal(bad.verdict.aDestroyed, false);

    const missing = factory();
    delete missing.destroyA;
    evaluateArmVerdict(missing, MIB);
    assert.equal(missing.pass, false, `${missing.name} must fail when destroyA is missing`);
    assert.equal(missing.verdict.aDestroyed, false);
  }

  for (const closeArm of [baseUploadSharingArm('close-tab'), baseCdpSharingOnArm('close-tab')]) {
    evaluateArmVerdict(closeArm, MIB);
    assert.equal(closeArm.pass, true);
    assert.equal('aDestroyed' in closeArm.verdict, false);
  }
});

test('evaluateRun returns non-zero exitCode on failed verdicts, arm errors, or empty runs', () => {
  assert.deepEqual(evaluateRun([baseUploadSharingArm(), baseAdversarialArm(), baseCowArm()], MIB), { failed: false, exitCode: 0 });

  const failedArm = baseCowArm();
  failedArm.stepsA.ok = false;
  assert.deepEqual(evaluateRun([baseUploadSharingArm(), failedArm], MIB), { failed: true, exitCode: 1 });

  assert.deepEqual(evaluateRun([{ name: 'fawn-doe-upload-sharing', ending: 'destroy-device', error: 'GPU crashed' }], MIB), { failed: true, exitCode: 1 });
  assert.deepEqual(evaluateRun([], MIB), { failed: true, exitCode: 1 });
});

test('hasConfiguredArms detects unconfigured Windows default env vs configured browser arms', () => {
  assert.equal(hasConfiguredArms({}, 'win32'), false);
  assert.equal(hasConfiguredArms({ SKIP_STOCK: '1' }, 'darwin'), false);
  assert.equal(hasConfiguredArms({ CHROME: 'C:\\chrome.exe' }, 'win32'), true);
  assert.equal(hasConfiguredArms({ FAWN_BINARY: 'C:\\chrome.exe', FAWN_DOE_LIB: 'C:\\webgpu_doe_c.dll' }, 'win32'), true);
  assert.equal(hasConfiguredArms({ FAWN_BINARY: 'C:\\chrome.exe' }, 'win32'), false);
});

test('parseSharedUploadStderr counts listed, first, joined, private-copy, and unreadable entries', () => {
  const parsed = parseSharedUploadStderr([
    'doe_shared_upload: 1 hashes listed',
    'doe_shared_upload: first size=67108864',
    'doe_shared_upload: joined size=67108864',
    'doe_shared_buffer_private_copy: path=write_buffer size=67108864',
  ].join('\r\n'));
  assert.equal(parsed.listedCount, 1);
  assert.deepEqual(parsed.listNotReadable, []);
  assert.equal(parsed.firstCount, 1);
  assert.equal(parsed.joinedCount, 1);
  assert.equal(parsed.joinedBytes, BYTES);
  assert.equal(parsed.privateCopyCount, 1);
  assert.equal(parsed.privateCopyBytes, BYTES);
});

test('unconfigured CLI invocation exits non-zero without creating or overwriting receipt files', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fawn-two-origin-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const tmpOut = path.join(tmpDir, 'should-not-exist.json');
  const cleanEnv = { ...process.env };
  delete cleanEnv.CHROME;
  delete cleanEnv.FAWN_BINARY;
  delete cleanEnv.FAWN_DOE_LIB;
  delete cleanEnv.FAWN_TEST_SHARED_WEIGHTS;
  delete cleanEnv.FAWN_TEST_ADVERSARIAL;
  if (process.platform !== 'win32') cleanEnv.SKIP_STOCK = '1';

  let caught = null;
  try {
    execFileSync(process.execPath, [runner, tmpOut], { env: cleanEnv, encoding: 'utf8', stdio: 'pipe' });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, 'expected non-zero exit when zero arms are configured');
  assert.equal(caught.status, 1);
  assert.match(String(caught.stderr), /No browser arms configured/);
  assert.equal(fs.existsSync(tmpOut), false, 'must not write receipt file on unconfigured fail-fast');

  // Default Windows invocation (no CLI out arg, no CHROME / FAWN_BINARY) must leave tracked stock-arms-receipt.json untouched.
  if (process.platform === 'win32' && fs.existsSync(trackedReceipt)) {
    const beforeBytes = fs.readFileSync(trackedReceipt);
    const beforeStat = fs.statSync(trackedReceipt);
    let winCaught = null;
    try {
      execFileSync(process.execPath, [runner], { env: cleanEnv, encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      winCaught = err;
    }
    assert.ok(winCaught, 'expected non-zero exit on default Windows invocation without browser env');
    assert.equal(winCaught.status, 1);
    assert.match(String(winCaught.stderr), /No browser arms configured/);
    assert.deepEqual(fs.readFileSync(trackedReceipt), beforeBytes, 'must not clobber tracked stock-arms-receipt.json');
    assert.equal(fs.statSync(trackedReceipt).mtimeMs, beforeStat.mtimeMs);
  }
});
