"""Unit controls for the cross-platform E1 capacity-vs-efficiency & adversarial evaluator."""

from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import subprocess
import sys
import unittest
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
EVAL_PATH = HERE / "evaluate-e1.py"
SCORER_PATH = HERE / "score-capacity.py"


def _load_module(name: str, path: Path) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


MOD = _load_module("evaluate_e1", EVAL_PATH)
SCORER = _load_module("score_capacity", SCORER_PATH)
TRUSTED_LIST_PATH = HERE / f"{SCORER.MODEL}.sha256"
TRUSTED_LIST_BYTES = TRUSTED_LIST_PATH.read_bytes()
TRUSTED_LIST_SHA256 = hashlib.sha256(TRUSTED_LIST_BYTES).hexdigest()
TRUSTED_LIST_COUNT = len(TRUSTED_LIST_BYTES.splitlines())
ORACLE_ANSWER = '{"Hazel":45,"Cedar":36,"Grove":28,"Amber":42,"Elm":54,"Delta":21,"Fern":13,"Birch":17}'


def _default_outputs(first_site: str = "A") -> dict[str, str]:
    survivor = "B" if first_site == "A" else "A"
    out = {f"{site}{i}": f"Reply {site}{i}" for site in ("A", "B") for i in range(1, 5)}
    out[f"{survivor}afterFirstClosed"] = "Survivor reply after first tab closed"
    return out


def make_stock_oom(
    sampler: str = "windows_private_and_gpu_counters",
    peak_mib: int = 15800,
    timestamp: str = "2026-12-28T20:00:01.000Z",
) -> dict[str, Any]:
    return {
        "schema": "fawn.shared-weights-real-model/v1",
        "timestamp": timestamp,
        "model": SCORER.MODEL,
        "sites": dict(SCORER.SITES),
        "concurrentPrompt": SCORER.PROMPT,
        "nothingInjected": True,
        "complete": True,
        "armsPlanned": ["stock-chrome"],
        "memorySampler": sampler,
        "arms": [{
            "name": "stock-chrome",
            "runtime": "stock",
            "repliesCompleted": False,
            "runtimeAbiMismatchLogged": False,
            "error": "GPU process allocation failed: out of memory",
            "memoryErrorLines": ["FATAL: Out of memory allocating 256 MiB storage buffer"],
            "gpuErrorLines": [],
            "sharedWritesRefused": {},
            "sharedUploads": {
                "listUnreadable": False,
                "listed": 0,
                "first": 0,
                "joined": 0,
                "joinedBytes": 0,
                "joinedMiB": 0,
            },
            "browserPeakDuringBLoadMiB": peak_mib,
            "peakDuringBLoadMiB": peak_mib - 1200,
        }],
    }


def make_sharing_ok(
    sampler: str = "windows_private_and_gpu_counters",
    peak_mib: int = 10400,
    joined_bytes: int = SCORER.ELIGIBLE_WEIGHT_BYTES,
    timestamp: str = "2026-12-28T20:10:01.000Z",
) -> dict[str, Any]:
    size = len(ORACLE_ANSWER.encode("utf-16-le")) // 2
    timeline = [[0, 0, 0], [500, 8, 1], [1000, 24, 18], [1500, size, size]]
    return {
        "schema": "fawn.shared-weights-real-model/v1",
        "timestamp": timestamp,
        "model": SCORER.MODEL,
        "sites": dict(SCORER.SITES),
        "concurrentPrompt": SCORER.PROMPT,
        "nothingInjected": True,
        "complete": True,
        "armsPlanned": ["doe-upload-sharing"],
        "memorySampler": sampler,
        "arms": [{
            "name": "doe-upload-sharing",
            "runtime": "doe",
            "repliesCompleted": True,
            "runtimeAbiMismatchLogged": False,
            "firstSite": "A",
            "outputs": _default_outputs("A"),
            "gpuErrorLines": [],
            "memoryErrorLines": [],
            "sharedWritesRefused": {},
            "sharedUploads": {
                "listUnreadable": False,
                "listSha256": TRUSTED_LIST_SHA256,
                "listed": TRUSTED_LIST_COUNT,
                "first": TRUSTED_LIST_COUNT,
                "joined": TRUSTED_LIST_COUNT,
                "joinedBytes": joined_bytes,
                "joinedMiB": (joined_bytes + 524_288) // 1_048_576,
            },
            "concurrent": {
                "prompt": SCORER.PROMPT,
                "growthSource": SCORER.GROWTH_SOURCE,
                "timeline": timeline,
                "intervals": 3,
                "intervalsAGrew": 3,
                "intervalsBGrew": 3,
                "intervalsBothGrew": 3,
                "assistantReplies": {"A": ORACLE_ANSWER, "B": ORACLE_ANSWER},
                "browserPeakMiB": peak_mib,
                "gpuPeakMiB": peak_mib - 900,
            },
        }],
    }


def make_stock_ok(
    sampler: str = "windows_private_and_gpu_counters",
    peak_mib: int = 14000,
    timestamp: str = "2026-12-28T20:05:01.000Z",
) -> dict[str, Any]:
    size = len(ORACLE_ANSWER.encode("utf-16-le")) // 2
    timeline = [[0, 0, 0], [500, 8, 1], [1000, 24, 18], [1500, size, size]]
    return {
        "schema": "fawn.shared-weights-real-model/v1",
        "timestamp": timestamp,
        "model": SCORER.MODEL,
        "sites": dict(SCORER.SITES),
        "concurrentPrompt": SCORER.PROMPT,
        "nothingInjected": True,
        "complete": True,
        "armsPlanned": ["stock-chrome"],
        "memorySampler": sampler,
        "arms": [{
            "name": "stock-chrome",
            "runtime": "stock",
            "repliesCompleted": True,
            "runtimeAbiMismatchLogged": False,
            "firstSite": "A",
            "outputs": _default_outputs("A"),
            "gpuErrorLines": [],
            "memoryErrorLines": [],
            "sharedWritesRefused": {},
            "sharedUploads": {
                "listUnreadable": False,
                "listed": 0,
                "first": 0,
                "joined": 0,
                "joinedBytes": 0,
                "joinedMiB": 0,
            },
            "concurrent": {
                "prompt": SCORER.PROMPT,
                "growthSource": SCORER.GROWTH_SOURCE,
                "timeline": timeline,
                "intervals": 3,
                "intervalsAGrew": 3,
                "intervalsBGrew": 3,
                "intervalsBothGrew": 3,
                "assistantReplies": {"A": ORACLE_ANSWER, "B": ORACLE_ANSWER},
                "browserPeakMiB": peak_mib,
                "gpuPeakMiB": peak_mib - 1000,
            },
        }],
    }


def make_adversarial_ok() -> dict[str, Any]:
    return {
        "passed": True,
        "checks": {
            "changedByteRejected": True,
            "writeAfterSharingCowIsolated": True,
            "closedSiteSurvival": True,
            "forgedHashAndUnlistedRejected": True,
            "soleHolderCowTiming": {
                "soleHolderPrivateCopyObserved": True,
                "soleHolderWriteMs": 4.2,
                "sharedHolderWriteMs": 4.3,
            },
            "publicAllowlistUploadTiming": {
                "allowlistScope": "public_listed_hashes_only",
                "firstUploadMs": 140.0,
                "joinedUploadMs": 22.0,
            },
        },
    }


def _distinct_stock_oom_pair(sampler: str = "windows_private_and_gpu_counters") -> list[dict[str, Any]]:
    return [
        make_stock_oom(sampler, peak_mib=15800, timestamp="2026-12-28T20:00:01.000Z"),
        make_stock_oom(sampler, peak_mib=16100, timestamp="2026-12-28T20:00:02.000Z"),
    ]


def _distinct_sharing_ok_pair(sampler: str = "windows_private_and_gpu_counters") -> list[dict[str, Any]]:
    return [
        make_sharing_ok(sampler, peak_mib=10400, timestamp="2026-12-28T20:10:01.000Z"),
        make_sharing_ok(sampler, peak_mib=10500, timestamp="2026-12-28T20:10:02.000Z"),
    ]


class EvaluateE1Test(unittest.TestCase):
    def test_positive_fixture_passes_canonical_scorer_directly(self) -> None:
        sharing = make_sharing_ok()
        status, reason = SCORER._score_arm(sharing["arms"][0], None)
        self.assertEqual(status, "correct", reason)

    def test_retained_phi_receipts_classify_as_efficiency_only_not_capacity_win(self) -> None:
        stock_file = HERE / "phi-concurrent-stock-chrome-receipt.json"
        sharing_file = HERE / "phi-concurrent-doe-upload-sharing-receipt.json"
        run = subprocess.run(
            [sys.executable, str(EVAL_PATH), "--stock", str(stock_file), "--sharing", str(sharing_file)],
            capture_output=True, text=True, check=True,
        )
        report = json.loads(run.stdout)
        self.assertEqual(report["classification"], "efficiency_only")
        self.assertFalse(report["capacityWinClaimed"])
        self.assertTrue(report["efficiencyClaimOnly"])
        self.assertFalse(report["throughputEfficiencyClaimed"])
        self.assertGreater(report["efficiencySavingsMiB"], 1500)
        self.assertEqual(report["memorySamplers"], ["macos_footprint"])

    def test_repeated_verified_stock_oom_plus_adversarial_promotes_capacity_win(self) -> None:
        for sampler in ("macos_footprint", "linux_proc_smaps_drm_fdinfo", "windows_private_and_gpu_counters"):
            with self.subTest(sampler=sampler):
                report = MOD.evaluate_e1(
                    _distinct_stock_oom_pair(sampler),
                    _distinct_sharing_ok_pair(sampler),
                    adversarial=make_adversarial_ok(),
                    min_joined_bytes=4_000_000_000,
                )
                self.assertEqual(report["classification"], "capacity_win")
                self.assertTrue(report["capacityWinClaimed"])
                self.assertEqual(report["sharingSummary"]["canonicalCorrectRuns"], 2)
                self.assertEqual(report["adversarialStatus"], "passed")
                self.assertEqual(report["blockers"], [])

    def test_duplicate_receipts_and_duplicate_timestamps_are_falsified(self) -> None:
        stock = _distinct_stock_oom_pair()
        sharing = _distinct_sharing_ok_pair()
        dup_both = MOD.evaluate_e1(
            [stock[0], copy.deepcopy(stock[0])],
            [sharing[0], copy.deepcopy(sharing[0])],
            adversarial=make_adversarial_ok(),
        )
        self.assertEqual(dup_both["classification"], "falsified")
        self.assertFalse(dup_both["capacityWinClaimed"])
        self.assertTrue(any("duplicate_receipt_digest" in b for b in dup_both["blockers"]))

        # Different payload but identical timestamp must also be rejected as non-distinct.
        same_ts_sharing = _distinct_sharing_ok_pair()
        same_ts_sharing[1]["timestamp"] = same_ts_sharing[0]["timestamp"]
        dup_ts = MOD.evaluate_e1(stock, same_ts_sharing, adversarial=make_adversarial_ok())
        self.assertEqual(dup_ts["classification"], "falsified")
        self.assertTrue(any("duplicate_receipt_timestamp" in b for b in dup_ts["blockers"]))

    def test_overbroad_oom_substrings_and_timeouts_are_falsified(self) -> None:
        for error in (
            "site B: no reply in 900 s",
            "navigation timeout in showroom",
            "GPU memory counters unavailable",
            "GPU device lost (no OOM detected)",
            "WebGPU device removed; OOM errors: 0",
        ):
            with self.subTest(error=error):
                stock = _distinct_stock_oom_pair()
                for r in stock:
                    r["arms"][0].update(error=error, memoryErrorLines=[], gpuErrorLines=[])
                report = MOD.evaluate_e1(stock, _distinct_sharing_ok_pair(), adversarial=make_adversarial_ok())
                self.assertEqual(report["classification"], "falsified")
                self.assertFalse(report["capacityWinClaimed"])
                self.assertEqual(report["stockSummary"]["verifiedOomRuns"], 0)
                self.assertTrue(report["blockers"])

    def test_wrong_model_incomplete_and_modified_pages_are_falsified(self) -> None:
        stock = _distinct_stock_oom_pair()
        sharing = _distinct_sharing_ok_pair()
        for r in sharing:
            r.update(model="unrelated", complete=False, nothingInjected=False)
        report = MOD.evaluate_e1(stock, sharing, adversarial=make_adversarial_ok())
        self.assertEqual(report["classification"], "falsified")
        self.assertFalse(report["capacityWinClaimed"])
        self.assertTrue(any("incomplete_receipt" in b for b in report["blockers"]))
        self.assertTrue(any("modified_page_contract" in b for b in report["blockers"]))
        self.assertTrue(any("mismatched_models" in b for b in report["blockers"]))

    def test_unmeasured_sharing_peaks_are_falsified(self) -> None:
        sharing = _distinct_sharing_ok_pair()
        for r in sharing:
            # Even if load-time peaks exist, concurrent peaks must be measured.
            r["arms"][0]["browserPeakDuringBLoadMiB"] = 9999
            r["arms"][0]["concurrent"].pop("browserPeakMiB")
            r["arms"][0]["concurrent"].pop("gpuPeakMiB")
        report = MOD.evaluate_e1(_distinct_stock_oom_pair(), sharing, adversarial=make_adversarial_ok())
        self.assertEqual(report["classification"], "falsified")
        self.assertFalse(report["capacityWinClaimed"])
        self.assertTrue(any("missing_measured_peak_memory" in b for b in report["blockers"]))

    def test_non_stock_arm_substituted_as_stock_is_falsified(self) -> None:
        for bad_name in ("doe-sharing-off", "dawn"):
            with self.subTest(bad_name=bad_name):
                stock = _distinct_stock_oom_pair()
                for r in stock:
                    r["armsPlanned"] = [bad_name]
                    r["arms"][0]["name"] = bad_name
                report = MOD.evaluate_e1(stock, _distinct_sharing_ok_pair(), adversarial=make_adversarial_ok())
                self.assertEqual(report["classification"], "falsified")
                self.assertFalse(report["capacityWinClaimed"])
                self.assertTrue(any("invalid_stock_arm_identity" in b for b in report["blockers"]))

    def test_single_variable_canonical_controls_are_falsified(self) -> None:
        # Control 1: only site A's Amber count changed 42 -> 41 (exact same length).
        wrong_digit = _distinct_sharing_ok_pair()
        wrong_digit[0]["arms"][0]["concurrent"]["assistantReplies"]["A"] = ORACLE_ANSWER.replace("42", "41")
        r_digit = MOD.evaluate_e1(_distinct_stock_oom_pair(), wrong_digit, adversarial=make_adversarial_ok())
        self.assertEqual(r_digit["classification"], "falsified")
        self.assertFalse(r_digit["capacityWinClaimed"])
        self.assertTrue(any("canonical_scorer_rejected" in b for b in r_digit["blockers"]))

        # Control 2: only timeline erased.
        no_timeline = _distinct_sharing_ok_pair()
        no_timeline[0]["arms"][0]["concurrent"]["timeline"] = []
        r_tl = MOD.evaluate_e1(_distinct_stock_oom_pair(), no_timeline, adversarial=make_adversarial_ok())
        self.assertEqual(r_tl["classification"], "falsified")
        self.assertFalse(r_tl["capacityWinClaimed"])
        self.assertTrue(any("canonical_scorer_rejected" in b for b in r_tl["blockers"]))

        # Control 3: forged allowlist SHA256.
        forged_list = _distinct_sharing_ok_pair()
        forged_list[0]["arms"][0]["sharedUploads"]["listSha256"] = "0" * 64
        r_list = MOD.evaluate_e1(_distinct_stock_oom_pair(), forged_list, adversarial=make_adversarial_ok())
        self.assertEqual(r_list["classification"], "falsified")
        self.assertTrue(any("canonical_scorer_rejected" in b for b in r_list["blockers"]))

        # Control 4: joinedBytes one byte below canonical MIN_JOINED_BYTES.
        below_floor = _distinct_sharing_ok_pair()
        jb = SCORER.MIN_JOINED_BYTES - 1
        below_floor[0]["arms"][0]["sharedUploads"].update(
            joinedBytes=jb, joinedMiB=(jb + 524_288) // 1_048_576,
        )
        r_floor = MOD.evaluate_e1(_distinct_stock_oom_pair(), below_floor, adversarial=make_adversarial_ok())
        self.assertEqual(r_floor["classification"], "falsified")
        self.assertTrue(any("canonical_scorer_rejected" in b for b in r_floor["blockers"]))

    def test_single_oom_or_missing_adversarial_is_diagnostic_only(self) -> None:
        single = MOD.evaluate_e1(
            [make_stock_oom()],
            _distinct_sharing_ok_pair(),
            adversarial=make_adversarial_ok(),
        )
        self.assertEqual(single["classification"], "diagnostic_only")
        self.assertFalse(single["capacityWinClaimed"])

        no_adv = MOD.evaluate_e1(
            _distinct_stock_oom_pair(),
            _distinct_sharing_ok_pair(),
            adversarial=None,
        )
        self.assertEqual(no_adv["classification"], "diagnostic_only")
        self.assertIn("adversarial_suite_not_run", no_adv["diagnosticReasons"])

    def test_every_adversarial_violation_falsifies(self) -> None:
        mutations = [
            ("changedByteRejected", lambda a: a["checks"].__setitem__("changedByteRejected", False)),
            ("writeAfterSharingCowIsolated", lambda a: a["checks"].__setitem__("writeAfterSharingCowIsolated", False)),
            ("closedSiteSurvival", lambda a: a["checks"].__setitem__("closedSiteSurvival", False)),
            ("forgedHashAndUnlistedRejected", lambda a: a["checks"].__setitem__("forgedHashAndUnlistedRejected", False)),
            ("soleHolderCow", lambda a: a["checks"]["soleHolderCowTiming"].__setitem__("soleHolderPrivateCopyObserved", False)),
            ("privateAllowlist", lambda a: a["checks"]["publicAllowlistUploadTiming"].__setitem__("allowlistScope", "arbitrary_private_buffers")),
        ]
        for label, mutate in mutations:
            with self.subTest(label=label):
                adv = make_adversarial_ok()
                mutate(adv)
                report = MOD.evaluate_e1(
                    _distinct_stock_oom_pair(),
                    _distinct_sharing_ok_pair(),
                    adversarial=adv,
                )
                self.assertEqual(report["classification"], "falsified")
                self.assertFalse(report["capacityWinClaimed"])
                self.assertTrue(report["blockers"])

    def test_completed_stock_with_oom_signal_never_counts_as_oom(self) -> None:
        s1 = make_stock_ok(timestamp="2026-12-28T20:05:01.000Z")
        s2 = make_stock_ok(peak_mib=14200, timestamp="2026-12-28T20:05:02.000Z")
        s1["arms"][0]["gpuErrorLines"] = ["FATAL: out of memory allocating storage buffer"]
        s2["arms"][0]["gpuErrorLines"] = ["FATAL: out of memory allocating storage buffer"]
        report = MOD.evaluate_e1([s1, s2], _distinct_sharing_ok_pair(), adversarial=make_adversarial_ok())
        self.assertEqual(report["classification"], "falsified")
        self.assertEqual(report["stockSummary"]["verifiedOomRuns"], 0)
        self.assertTrue(any("stock_completed_with_oom_signal" in b for b in report["blockers"]))

    def test_mixed_stock_oom_and_complete_or_unknown_sampler_is_diagnostic_only(self) -> None:
        stock_ok = make_stock_ok(timestamp="2026-12-28T20:05:01.000Z")
        mixed = MOD.evaluate_e1(
            [make_stock_oom(timestamp="2026-12-28T20:00:01.000Z"), stock_ok],
            _distinct_sharing_ok_pair(),
            adversarial=make_adversarial_ok(),
        )
        self.assertEqual(mixed["classification"], "diagnostic_only")
        self.assertIn("inconsistent_stock_oom_and_complete", mixed["diagnosticReasons"])

        no_sampler_stock = copy.deepcopy(stock_ok)
        del no_sampler_stock["memorySampler"]
        no_sampler_sharing = make_sharing_ok()
        del no_sampler_sharing["memorySampler"]
        unknown = MOD.evaluate_e1(
            [no_sampler_stock],
            [no_sampler_sharing],
            adversarial=make_adversarial_ok(),
        )
        self.assertEqual(unknown["classification"], "diagnostic_only")
        self.assertIn("missing_verified_memory_sampler", unknown["diagnosticReasons"])

    def test_explicit_replies_completed_still_requires_nonempty_two_site_replies(self) -> None:
        bad_sharing = _distinct_sharing_ok_pair()
        bad_sharing[0]["arms"][0]["concurrent"]["assistantReplies"] = {"A": ORACLE_ANSWER, "B": "ERROR empty reply"}
        report = MOD.evaluate_e1(
            _distinct_stock_oom_pair(),
            bad_sharing,
            adversarial=make_adversarial_ok(),
        )
        self.assertEqual(report["classification"], "falsified")
        self.assertTrue(any("canonical_scorer_rejected" in b for b in report["blockers"]))

    def test_multiarm_stock_abi_checks_matched_stock_arm_not_arms_zero(self) -> None:
        for tag, expected in (("valid", "capacity_win"), ("stock_missing", "falsified"), ("other_missing", "capacity_win")):
            with self.subTest(tag=tag):
                stock = _distinct_stock_oom_pair()
                for receipt in stock:
                    orig = receipt["arms"][0]
                    other = copy.deepcopy(orig)
                    other.update(name="dawn", runtime="dawn")
                    if tag == "stock_missing":
                        del orig["runtimeAbiMismatchLogged"]
                    elif tag == "other_missing":
                        del other["runtimeAbiMismatchLogged"]
                    receipt["arms"] = [other, orig]
                    receipt["armsPlanned"] = ["dawn", "stock-chrome"]
                report = MOD.evaluate_e1(stock, _distinct_sharing_ok_pair(), adversarial=make_adversarial_ok())
                self.assertEqual(report["classification"], expected)
                if tag == "stock_missing":
                    self.assertTrue(any("missing_explicit_abi_check" in b for b in report["blockers"]))

    def test_canonical_efficiency_path_never_falls_back_on_wrong_answer_or_missing_timeline(self) -> None:
        pos = MOD.evaluate_e1([make_stock_ok()], [make_sharing_ok()], adversarial=make_adversarial_ok())
        self.assertEqual(pos["classification"], "efficiency_only")
        self.assertEqual(pos["blockers"], [])

        for role, mutation in (
            ("sharing", "wrong_answer"),
            ("sharing", "no_timeline"),
            ("stock", "wrong_answer"),
            ("stock", "no_timeline"),
        ):
            with self.subTest(role=role, mutation=mutation):
                stock = make_stock_ok()
                sharing = make_sharing_ok()
                target = sharing if role == "sharing" else stock
                concurrent = target["arms"][0]["concurrent"]
                if mutation == "no_timeline":
                    concurrent["timeline"] = []
                else:
                    concurrent["assistantReplies"]["A"] = ORACLE_ANSWER.replace("42", "41")
                report = MOD.evaluate_e1([stock], [sharing], adversarial=make_adversarial_ok())
                self.assertEqual(report["classification"], "falsified")
                self.assertTrue(any(f"{role}[0]:canonical_scorer_rejected" in b for b in report["blockers"]))

    def test_missing_single_sampler_or_browser_peak_stays_diagnostic_not_efficiency_only(self) -> None:
        stock_no_sampler = make_stock_ok()
        del stock_no_sampler["memorySampler"]
        r_sampler = MOD.evaluate_e1([stock_no_sampler], [make_sharing_ok()], adversarial=make_adversarial_ok())
        self.assertEqual(r_sampler["classification"], "diagnostic_only")
        self.assertIn("missing_verified_memory_sampler", r_sampler["diagnosticReasons"])

        # Dropping browserPeakMiB from an expensive sharing run must NEVER flip falsified -> efficiency_only.
        stock = make_stock_ok(peak_mib=14000)
        cheap = make_sharing_ok(peak_mib=10400, timestamp="2026-12-28T20:10:01.000Z")
        expensive = make_sharing_ok(peak_mib=20500, timestamp="2026-12-28T20:17:01.000Z")
        r_full = MOD.evaluate_e1([stock], [cheap, expensive], adversarial=make_adversarial_ok())
        self.assertEqual(r_full["classification"], "falsified")
        self.assertLess(r_full["efficiencySavingsMiB"], 0)

        del expensive["arms"][0]["concurrent"]["browserPeakMiB"]
        r_missing_peak = MOD.evaluate_e1([stock], [cheap, expensive], adversarial=make_adversarial_ok())
        self.assertEqual(r_missing_peak["classification"], "diagnostic_only")
        self.assertIsNone(r_missing_peak["efficiencySavingsMiB"])
        self.assertTrue(any("missing_browser_peak_on_compared_runs" in d for d in r_missing_peak["diagnosticReasons"]))

    def test_post_completion_teardown_oom_with_valid_target_replies_never_promotes_capacity_win(self) -> None:
        stock = _distinct_stock_oom_pair()
        done = make_stock_ok()["arms"][0]
        for receipt in stock:
            arm = receipt["arms"][0]
            arm.update(
                concurrent=copy.deepcopy(done["concurrent"]),
                outputs=copy.deepcopy(done["outputs"]),
                firstSite=done["firstSite"],
                error="out of memory during teardown after both sites completed",
                repliesCompleted=False,
            )
        report = MOD.evaluate_e1(stock, _distinct_sharing_ok_pair(), adversarial=make_adversarial_ok())
        self.assertEqual(report["classification"], "falsified")
        self.assertFalse(report["capacityWinClaimed"])
        self.assertEqual(report["stockSummary"]["verifiedOomRuns"], 0)
        self.assertTrue(any("stock_completed_with_oom_signal" in b for b in report["blockers"]))


if __name__ == "__main__":
    unittest.main()
