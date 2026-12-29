"""Cross-platform E1 capacity-vs-efficiency and adversarial evaluator.

Strictly separates true capacity wins (repeated distinct measured stock OOM
paired with repeated distinct canonical two-site sharing verified by
score-capacity.py and passing adversarial isolation controls) from
memory-efficiency-only reductions (where stock also succeeds), diagnostic-only
runs, and falsified claims.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import re
import statistics
import tempfile
from pathlib import Path
from typing import Any

SCHEMA_VERSION = "fawn.e1-capacity-efficiency-evaluation/v1"
RECEIPT_SCHEMA = "fawn.shared-weights-real-model/v1"
MIN_REPEATED_RUNS = 2
DEFAULT_SCORER_PATH = Path(__file__).resolve().with_name("score-capacity.py")

TIMEOUT_PATTERN = re.compile(
    r"\b(?:timed?\s*out|no\s+reply\s+in\s+\d+|navigation\s+timeout|launch\s+timeout)\b",
    re.IGNORECASE,
)
NEGATED_OOM_PATTERN = re.compile(
    r"(?:\b(?:no|not|without|zero)\s+(?:out[\s_-]+of[\s_-]+memory|oom)\b"
    r"|\b(?:out[\s_-]+of[\s_-]+memory|oom)(?:\s+(?:errors?|kills?|events?|count))?\s*[:=]\s*(?:0|false|none|no)\b"
    r"|\b0\s+(?:out[\s_-]+of[\s_-]+memory|oom)(?:\s+errors?)?\b)",
    re.IGNORECASE,
)
OOM_PATTERN = re.compile(
    r"(?:\bout[\s_-]+of[\s_-]+memory\b"
    r"|\b(?:gpu|vram|device|buffer|memory|heap)[\s_-]+allocation[\s_-]+failed\b"
    r"|\ballocation[\s_-]+failed\b"
    r"|\bstd::bad_alloc\b|\bbad_alloc\b"
    r"|\binsufficient[\s_-]+memory\b"
    r"|\bmemory[\s_-]+exhausted\b"
    r"|\boom(?:[\s_-]+(?:kill(?:ed)?|error|abort(?:ed)?))?\b"
    r"|\b(?:vk_error_out_of_device_memory|error_out_of_device_memory|e_outofmemory|wgpuerrortype_outofmemory)\b"
    r"|\bkilled\b.*\bmemory\b)",
    re.IGNORECASE,
)


def _line_has_affirmative_oom(text: str) -> bool:
    if not text:
        return False
    cleaned = NEGATED_OOM_PATTERN.sub(" ", text)
    return bool(OOM_PATTERN.search(cleaned))
VALID_MEMORY_SAMPLERS = frozenset({
    "macos_footprint",
    "linux_proc_smaps_drm_fdinfo",
    "windows_private_and_gpu_counters",
})
REQUIRED_ADVERSARIAL_BOOLEANS = (
    "changedByteRejected",
    "writeAfterSharingCowIsolated",
    "closedSiteSurvival",
    "forgedHashAndUnlistedRejected",
)
ZERO_CONTROL_UPLOAD_FIELDS = ("listed", "first", "joined", "joinedBytes", "joinedMiB")


def _load_canonical_scorer(scorer_path: Path = DEFAULT_SCORER_PATH) -> Any:
    spec = importlib.util.spec_from_file_location("doe_canonical_score_capacity", scorer_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"unable to load canonical scorer: {scorer_path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _positive_number(value: Any) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0:
        return float(value)
    return None


def _canonical_receipt_digest(receipt: dict[str, Any]) -> str:
    encoded = json.dumps(receipt, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _extract_concurrent_peak_mib(arm: dict[str, Any]) -> tuple[float | None, float | None]:
    concurrent = arm.get("concurrent")
    if not isinstance(concurrent, dict):
        return (None, None)
    return (
        _positive_number(concurrent.get("browserPeakMiB")),
        _positive_number(concurrent.get("gpuPeakMiB")),
    )


def _extract_peak_mib(arm: dict[str, Any], *, require_concurrent: bool = False) -> tuple[float | None, float | None]:
    if require_concurrent:
        return _extract_concurrent_peak_mib(arm)
    concurrent = arm.get("concurrent") or {}
    if not isinstance(concurrent, dict):
        concurrent = {}
    browser_candidates = [
        _positive_number(concurrent.get("browserPeakMiB")),
        _positive_number(arm.get("browserPeakDuringBLoadMiB")),
        _positive_number(arm.get("afterBBrowserMiB")),
    ]
    gpu_candidates = [
        _positive_number(concurrent.get("gpuPeakMiB")),
        _positive_number(arm.get("peakDuringBLoadMiB")),
        _positive_number(arm.get("afterBMiB")),
    ]
    browser_vals = [v for v in browser_candidates if v is not None]
    gpu_vals = [v for v in gpu_candidates if v is not None]
    return (max(browser_vals) if browser_vals else None, max(gpu_vals) if gpu_vals else None)


def _infer_memory_sampler(receipt: dict[str, Any]) -> str | None:
    explicit = receipt.get("memorySampler")
    if isinstance(explicit, str) and explicit in VALID_MEMORY_SAMPLERS:
        return explicit
    measure = str(receipt.get("measure") or "").lower()
    if "footprint" in measure:
        return "macos_footprint"
    if "smaps" in measure or "drm_fdinfo" in measure:
        return "linux_proc_smaps_drm_fdinfo"
    if "privatememorysize64" in measure or "gpu process memory" in measure:
        return "windows_private_and_gpu_counters"
    return None


def _is_verified_oom(arm: dict[str, Any]) -> tuple[bool, bool]:
    """Return (is_verified_oom, is_timeout_only)."""
    mem_errors = [line for line in (arm.get("memoryErrorLines") or []) if isinstance(line, str) and line.strip()]
    gpu_errors = [line for line in (arm.get("gpuErrorLines") or []) if isinstance(line, str) and line.strip()]
    err_text = str(arm.get("error") or "")

    err_is_timeout = bool(TIMEOUT_PATTERN.search(err_text))
    mem_has_oom = any(_line_has_affirmative_oom(line) for line in mem_errors)
    gpu_has_oom = any(_line_has_affirmative_oom(line) for line in gpu_errors)
    err_has_oom = _line_has_affirmative_oom(err_text) and not err_is_timeout

    if err_is_timeout and not mem_has_oom and not gpu_has_oom:
        return (False, True)

    has_oom_signal = mem_has_oom or gpu_has_oom or err_has_oom
    browser_peak, gpu_peak = _extract_peak_mib(arm, require_concurrent=False)
    has_measured_memory = browser_peak is not None or gpu_peak is not None
    return (has_oom_signal and has_measured_memory, err_is_timeout and not has_oom_signal)


def _validate_receipt_envelope(
    receipt: Any,
    *,
    role: str,
    idx: int,
    expected_arm_name: str,
    expected_runtime: str,
) -> tuple[dict[str, Any] | None, list[str], str | None, dict[str, Any] | None]:
    """Validate receipt-level contract and extract the single expected arm."""
    prefix = f"{role}[{idx}]"
    issues: list[str] = []
    if not isinstance(receipt, dict):
        return (None, [f"{prefix}:receipt_not_object"], None, None)
    if receipt.get("schema") != RECEIPT_SCHEMA:
        issues.append(f"{prefix}:invalid_schema:{receipt.get('schema')}")
    if receipt.get("complete") is not True:
        issues.append(f"{prefix}:incomplete_receipt")
    if receipt.get("nothingInjected") is not True:
        issues.append(f"{prefix}:modified_page_contract")
    if receipt.get("singleSite") is not None:
        issues.append(f"{prefix}:unexpected_single_site_control")

    model = receipt.get("model")
    if not isinstance(model, str) or not model.strip():
        issues.append(f"{prefix}:missing_model")
        model = None

    sites = receipt.get("sites")
    if (
        not isinstance(sites, dict)
        or set(sites.keys()) != {"A", "B"}
        or any(not isinstance(v, str) or not v.strip() for v in sites.values())
    ):
        issues.append(f"{prefix}:invalid_sites")
        sites = None

    planned = receipt.get("armsPlanned")
    if not isinstance(planned, list) or not planned or len(set(planned)) != len(planned):
        issues.append(f"{prefix}:invalid_arms_planned")
        planned_set: set[str] | None = None
    else:
        planned_set = set(planned)
        if expected_arm_name not in planned_set:
            issues.append(f"{prefix}:missing_expected_planned_arm:{expected_arm_name}")

    arms = receipt.get("arms")
    if not isinstance(arms, list) or not arms:
        issues.append(f"{prefix}:missing_arms")
        return (None, issues, model, sites)

    recorded_names: list[str] = []
    matched_arm: dict[str, Any] | None = None
    for arm in arms:
        if not isinstance(arm, dict) or not isinstance(arm.get("name"), str):
            issues.append(f"{prefix}:invalid_arm_entry")
            continue
        arm_name = arm["name"]
        recorded_names.append(arm_name)
        if arm_name == expected_arm_name:
            matched_arm = arm

    if len(set(recorded_names)) != len(recorded_names):
        issues.append(f"{prefix}:duplicate_arms_in_receipt")
    if planned_set is not None and set(recorded_names) != planned_set:
        issues.append(f"{prefix}:arms_planned_and_recorded_mismatch")

    if matched_arm is None:
        issues.append(f"{prefix}:invalid_{role}_arm_identity:expected_{expected_arm_name}")
        return (None, issues, model, sites)

    if matched_arm.get("runtime") != expected_runtime:
        issues.append(
            f"{prefix}:invalid_{role}_runtime:{matched_arm.get('runtime')}_expected_{expected_runtime}"
        )
    if matched_arm.get("runtimeAbiMismatchLogged") is True:
        issues.append(f"{prefix}:runtime_abi_mismatch")

    return (matched_arm, issues, model, sites)


def _check_stock_zero_sharing(arm: dict[str, Any]) -> list[str]:
    counts = arm.get("sharedUploads")
    if counts is None:
        return []
    if not isinstance(counts, dict):
        return ["stock_invalid_shared_uploads"]
    issues: list[str] = []
    for field in ZERO_CONTROL_UPLOAD_FIELDS:
        if field in counts:
            val = counts[field]
            if type(val) is not int or val != 0:
                issues.append(f"stock_nonzero_shared_upload:{field}={val}")
    return issues


def _check_distinct_runs(receipts: list[dict[str, Any]], *, role: str) -> tuple[list[str], list[str]]:
    """Verify receipts represent distinct runs (unique digests & timestamps)."""
    blockers: list[str] = []
    diagnostics: list[str] = []
    seen_digests: set[str] = set()
    seen_timestamps: set[str] = set()
    for idx, receipt in enumerate(receipts):
        if not isinstance(receipt, dict):
            continue
        digest = _canonical_receipt_digest(receipt)
        if digest in seen_digests:
            blockers.append(f"{role}[{idx}]:duplicate_receipt_digest")
        seen_digests.add(digest)

        ts = receipt.get("timestamp")
        if isinstance(ts, str) and ts.strip():
            norm_ts = ts.strip()
            if norm_ts in seen_timestamps:
                blockers.append(f"{role}[{idx}]:duplicate_receipt_timestamp:{norm_ts}")
            seen_timestamps.add(norm_ts)
        else:
            diagnostics.append(f"{role}[{idx}]:missing_receipt_timestamp")
    return (blockers, diagnostics)


def _score_arm_via_canonical(scorer: Any, receipt: dict[str, Any], arm_name: str) -> tuple[bool, str]:
    """Delegate receipt validation directly to canonical score-capacity.py for a named arm."""
    with tempfile.TemporaryDirectory() as tmpdir:
        path = Path(tmpdir) / "receipt.json"
        path.write_text(json.dumps(receipt), encoding="utf-8")
        try:
            rows = scorer._score_file(path)
        except (OSError, ValueError, RecursionError) as error:
            return (False, f"exception:{error}")
    matched_rows = [row for row in rows if row[0] == arm_name]
    if not matched_rows:
        return (False, f"missing_{arm_name}_arm")
    _, status, reason = matched_rows[0]
    if status != "correct":
        return (False, f"{status}:{reason}")
    return (True, reason)


def _is_canonical_receipt(scorer: Any, receipt: dict[str, Any]) -> bool:
    """Return True if receipt uses the canonical capacity-scorer contract (not legacy retained Phi)."""
    if receipt.get("model") == scorer.MODEL or "concurrentPrompt" in receipt:
        return True
    arms = receipt.get("arms")
    if isinstance(arms, list):
        for arm in arms:
            if not isinstance(arm, dict):
                continue
            if "repliesCompleted" in arm:
                return True
            concurrent = arm.get("concurrent")
            if isinstance(concurrent, dict) and "assistantReplies" in concurrent:
                return True
    return False


def _has_two_site_replies(arm: dict[str, Any]) -> bool:
    concurrent = arm.get("concurrent")
    if not isinstance(concurrent, dict):
        return False
    replies = concurrent.get("assistantReplies")
    if not isinstance(replies, dict):
        replies = concurrent.get("replies")
    if not isinstance(replies, dict) or set(replies.keys()) != {"A", "B"}:
        return False
    if any(not isinstance(v, str) or not v.strip() or v.startswith("ERROR ") for v in replies.values()):
        return False
    outputs = arm.get("outputs")
    if isinstance(outputs, dict) and any(
        not isinstance(v, str) or not v.strip() or v.startswith("ERROR ") for v in outputs.values()
    ):
        return False
    return True


def _arm_replies_completed(arm: dict[str, Any]) -> tuple[bool, bool]:
    """Return (completed, is_legacy_inferred)."""
    if arm.get("error"):
        return (False, False)
    explicit = arm.get("repliesCompleted")
    if explicit is False:
        return (False, False)
    if not _has_two_site_replies(arm):
        return (False, False)
    if explicit is True:
        return (True, False)
    outputs = arm.get("outputs")
    ok = isinstance(outputs, dict) and bool(outputs)
    return (ok, ok)


def _check_legacy_sharing_arm(arm: dict[str, Any], min_joined_bytes: int) -> tuple[list[str], list[str], int | None]:
    """Structural check for legacy retained efficiency_only receipts (NEVER promotes capacity_win)."""
    issues: list[str] = []
    diagnostic: list[str] = []
    if arm.get("error"):
        issues.append(f"sharing_arm_error:{arm['error']}")
    completed, legacy_completed = _arm_replies_completed(arm)
    if not completed:
        issues.append("sharing_replies_not_completed")
    elif legacy_completed:
        diagnostic.append("legacy_receipt_missing_explicit_repliesCompleted")
    if arm.get("runtimeAbiMismatchLogged") is not False:
        issues.append("sharing_abi_mismatch")
    if arm.get("gpuErrorLines"):
        issues.append("sharing_gpu_errors_present")
    if arm.get("memoryErrorLines"):
        issues.append("sharing_memory_errors_present")
    if arm.get("sharedWritesRefused"):
        issues.append("sharing_writes_refused")
    counts = arm.get("sharedUploads")
    exact_joined_bytes: int | None = None
    if not isinstance(counts, dict):
        issues.append("missing_shared_uploads")
    else:
        if counts.get("listUnreadable") is not False:
            issues.append("upload_list_unreadable")
        joined = counts.get("joined")
        joined_bytes = counts.get("joinedBytes")
        joined_mib = counts.get("joinedMiB")
        if type(joined) is not int or joined <= 0:
            issues.append("zero_joined_uploads")
        if type(joined_bytes) is int:
            exact_joined_bytes = joined_bytes
            if joined_bytes < min_joined_bytes:
                issues.append(f"joined_bytes_below_floor:{joined_bytes}_lt_{min_joined_bytes}")
        elif type(joined_mib) is int and joined_mib > 0 and min_joined_bytes <= 1:
            diagnostic.append("legacy_receipt_missing_exact_joinedBytes")
            exact_joined_bytes = joined_mib * 1_048_576
        else:
            issues.append(f"joined_bytes_below_floor:{joined_bytes}_lt_{min_joined_bytes}")
    first_site = arm.get("firstSite")
    survivor = "B" if first_site == "A" else ("A" if first_site == "B" else None)
    outputs = arm.get("outputs") or {}
    if not survivor or not isinstance(outputs.get(f"{survivor}afterFirstClosed"), str) or not outputs[f"{survivor}afterFirstClosed"].strip():
        issues.append("missing_survivor_reply_after_first_closed")
    concurrent = arm.get("concurrent") or {}
    if type(concurrent.get("intervalsBothGrew")) is not int or concurrent["intervalsBothGrew"] <= 0:
        issues.append("no_concurrent_overlap_growth")
    return (issues, diagnostic, exact_joined_bytes)


def _evaluate_adversarial(adversarial: dict[str, Any] | None) -> tuple[str, list[str], list[str], dict[str, Any] | None]:
    """Return (status, blockers, diagnostic_reasons, summary)."""
    if adversarial is None:
        return ("not_run", [], ["adversarial_suite_not_run"], None)
    blockers: list[str] = []
    diagnostic: list[str] = []
    checks = adversarial.get("checks")
    if not isinstance(checks, dict):
        return ("failed", ["adversarial_missing_checks"], [], None)

    for key in REQUIRED_ADVERSARIAL_BOOLEANS:
        if checks.get(key) is not True:
            blockers.append(f"adversarial_failed:{key}")

    cow_timing = checks.get("soleHolderCowTiming")
    if not isinstance(cow_timing, dict) or cow_timing.get("soleHolderPrivateCopyObserved") is not True:
        blockers.append("adversarial_failed:soleHolderPrivateCopyObserved")
    else:
        sole_ms = _positive_number(cow_timing.get("soleHolderWriteMs"))
        shared_ms = _positive_number(cow_timing.get("sharedHolderWriteMs"))
        if sole_ms is None or shared_ms is None:
            blockers.append("adversarial_invalid:soleHolderCowTiming_samples")

    upload_disclosure = checks.get("publicAllowlistUploadTiming")
    if not isinstance(upload_disclosure, dict):
        blockers.append("adversarial_missing:publicAllowlistUploadTiming")
    else:
        if upload_disclosure.get("allowlistScope") != "public_listed_hashes_only":
            blockers.append(f"adversarial_failed:allowlistScope:{upload_disclosure.get('allowlistScope')}")
        if _positive_number(upload_disclosure.get("firstUploadMs")) is None or _positive_number(upload_disclosure.get("joinedUploadMs")) is None:
            blockers.append("adversarial_invalid:upload_timing_disclosure_samples")

    if adversarial.get("passed") is not True and not blockers:
        blockers.append("adversarial_top_level_passed_false")

    status = "passed" if not blockers else "failed"
    summary = {
        "status": status,
        "allowlistScope": (upload_disclosure or {}).get("allowlistScope") if isinstance(upload_disclosure, dict) else None,
        "soleHolderPrivateCopyObserved": (cow_timing or {}).get("soleHolderPrivateCopyObserved") if isinstance(cow_timing, dict) else None,
        "firstUploadMs": (upload_disclosure or {}).get("firstUploadMs") if isinstance(upload_disclosure, dict) else None,
        "joinedUploadMs": (upload_disclosure or {}).get("joinedUploadMs") if isinstance(upload_disclosure, dict) else None,
    }
    return (status, blockers, diagnostic, summary)


def evaluate_e1(
    stock_receipts: list[dict[str, Any]],
    sharing_receipts: list[dict[str, Any]],
    *,
    adversarial: dict[str, Any] | None = None,
    min_joined_bytes: int = 1,
    scorer_path: Path = DEFAULT_SCORER_PATH,
) -> dict[str, Any]:
    scorer = _load_canonical_scorer(scorer_path)
    blockers: list[str] = []
    diagnostic_reasons: list[str] = []

    if not stock_receipts:
        blockers.append("missing_stock_receipts")
    if not sharing_receipts:
        blockers.append("missing_sharing_receipts")

    dup_stock_blockers, dup_stock_diag = _check_distinct_runs(stock_receipts, role="stock")
    dup_share_blockers, dup_share_diag = _check_distinct_runs(sharing_receipts, role="sharing")
    blockers.extend(dup_stock_blockers)
    blockers.extend(dup_share_blockers)
    diagnostic_reasons.extend(dup_stock_diag)
    diagnostic_reasons.extend(dup_share_diag)

    samplers: set[str] = set()
    missing_sampler_count = 0
    models: set[str] = set()
    sites_digests: set[str] = set()

    stock_oom_count = 0
    stock_timeout_count = 0
    stock_ok_count = 0
    stock_browser_peaks: list[float] = []
    stock_gpu_peaks: list[float] = []
    matched_stock_arms: list[dict[str, Any] | None] = []

    for idx, receipt in enumerate(stock_receipts):
        sampler = _infer_memory_sampler(receipt) if isinstance(receipt, dict) else None
        if sampler:
            samplers.add(sampler)
        else:
            missing_sampler_count += 1
            diagnostic_reasons.append(f"unknown_memory_sampler:stock[{idx}]")

        arm, env_issues, model, sites = _validate_receipt_envelope(
            receipt,
            role="stock",
            idx=idx,
            expected_arm_name="stock-chrome",
            expected_runtime="stock",
        )
        matched_stock_arms.append(arm)
        blockers.extend(env_issues)
        if model:
            models.add(model)
        if sites:
            sites_digests.add(json.dumps(sites, sort_keys=True))
        if arm is None:
            continue

        blockers.extend(f"stock[{idx}]:{issue}" for issue in _check_stock_zero_sharing(arm))

        is_oom, is_timeout = _is_verified_oom(arm)
        completed, legacy_completed = _arm_replies_completed(arm)
        b_peak, g_peak = _extract_peak_mib(arm, require_concurrent=completed)
        if b_peak is None and g_peak is None:
            blockers.append(f"stock[{idx}]:missing_measured_peak_memory")
        if b_peak is not None:
            stock_browser_peaks.append(b_peak)
        if g_peak is not None:
            stock_gpu_peaks.append(g_peak)

        has_target_replies = _has_two_site_replies(arm)
        if (completed or has_target_replies) and is_oom:
            blockers.append(f"stock_completed_with_oom_signal:stock[{idx}]")
        elif completed:
            if _is_canonical_receipt(scorer, receipt):
                canonical_stock_ok, canonical_stock_reason = _score_arm_via_canonical(
                    scorer, receipt, "stock-chrome"
                )
                if not canonical_stock_ok:
                    blockers.append(f"stock[{idx}]:canonical_scorer_rejected:{canonical_stock_reason}")
                else:
                    stock_ok_count += 1
            else:
                stock_ok_count += 1
                if legacy_completed:
                    diagnostic_reasons.append(f"stock[{idx}]:legacy_receipt_missing_explicit_repliesCompleted")
        elif is_oom:
            if arm.get("repliesCompleted") is not False:
                blockers.append(f"stock[{idx}]:oom_missing_explicit_repliesCompleted_false")
            else:
                stock_oom_count += 1
        elif is_timeout:
            stock_timeout_count += 1
            blockers.append(f"stock_failure_not_oom_timeout:stock[{idx}]")
        else:
            blockers.append(f"stock_failure_unverified_cause:stock[{idx}]")

    is_capacity_candidate = stock_oom_count > 0 and stock_ok_count == 0
    effective_min_joined_bytes = max(min_joined_bytes, scorer.MIN_JOINED_BYTES) if is_capacity_candidate else min_joined_bytes

    # For capacity_win candidates, enforce canonical stock prompt/model/sites/ABI contract on the matched stock arm.
    if is_capacity_candidate:
        for idx, receipt in enumerate(stock_receipts):
            if not isinstance(receipt, dict):
                continue
            if receipt.get("model") != scorer.MODEL:
                blockers.append(f"stock[{idx}]:canonical_model_mismatch:{receipt.get('model')}")
            if receipt.get("sites") != scorer.SITES:
                blockers.append(f"stock[{idx}]:canonical_sites_mismatch")
            if receipt.get("concurrentPrompt") != scorer.PROMPT:
                blockers.append(f"stock[{idx}]:canonical_prompt_mismatch")
            matched_arm = matched_stock_arms[idx] if idx < len(matched_stock_arms) else None
            if matched_arm is not None and matched_arm.get("runtimeAbiMismatchLogged") is not False:
                blockers.append(f"stock[{idx}]:missing_explicit_abi_check")

    sharing_ok_count = 0
    sharing_canonical_ok_count = 0
    sharing_browser_peaks: list[float] = []
    sharing_gpu_peaks: list[float] = []
    sharing_joined_bytes: list[int] = []

    for idx, receipt in enumerate(sharing_receipts):
        sampler = _infer_memory_sampler(receipt) if isinstance(receipt, dict) else None
        if sampler:
            samplers.add(sampler)
        else:
            missing_sampler_count += 1
            diagnostic_reasons.append(f"unknown_memory_sampler:sharing[{idx}]")

        arm, env_issues, model, sites = _validate_receipt_envelope(
            receipt,
            role="sharing",
            idx=idx,
            expected_arm_name="doe-upload-sharing",
            expected_runtime="doe",
        )
        blockers.extend(env_issues)
        if model:
            models.add(model)
        if sites:
            sites_digests.add(json.dumps(sites, sort_keys=True))
        if arm is None:
            continue

        b_peak, g_peak = _extract_peak_mib(arm, require_concurrent=True)
        if b_peak is None and g_peak is None:
            blockers.append(f"sharing[{idx}]:missing_measured_peak_memory")
        if b_peak is not None:
            sharing_browser_peaks.append(b_peak)
        if g_peak is not None:
            sharing_gpu_peaks.append(g_peak)

        counts = arm.get("sharedUploads") if isinstance(arm.get("sharedUploads"), dict) else {}
        jb = counts.get("joinedBytes")
        require_canonical = is_capacity_candidate or _is_canonical_receipt(scorer, receipt)

        if require_canonical:
            canonical_ok, canonical_reason = _score_arm_via_canonical(scorer, receipt, "doe-upload-sharing")
            if not canonical_ok:
                blockers.append(f"sharing[{idx}]:canonical_scorer_rejected:{canonical_reason}")
            else:
                if type(jb) is not int or jb < effective_min_joined_bytes:
                    blockers.append(
                        f"sharing[{idx}]:joined_bytes_below_floor:{jb}_lt_{effective_min_joined_bytes}"
                    )
                else:
                    sharing_ok_count += 1
                    sharing_canonical_ok_count += 1
                    sharing_joined_bytes.append(jb)
        else:
            # Pure legacy retained efficiency_only path (never eligible for capacity_win).
            issues, diag, legacy_jb = _check_legacy_sharing_arm(arm, effective_min_joined_bytes)
            diagnostic_reasons.extend(f"sharing[{idx}]:{d}" for d in diag)
            if issues:
                blockers.extend(f"sharing[{idx}]:{issue}" for issue in issues)
            else:
                sharing_ok_count += 1
                if type(legacy_jb) is int:
                    sharing_joined_bytes.append(legacy_jb)

    if len(models) > 1:
        blockers.append(f"mismatched_models:{','.join(sorted(models))}")
    if len(sites_digests) > 1:
        blockers.append("mismatched_sites_across_receipts")
    if len(samplers) > 1:
        blockers.append(f"mixed_memory_samplers:{','.join(sorted(samplers))}")

    adv_status, adv_blockers, adv_diag, adv_summary = _evaluate_adversarial(adversarial)
    blockers.extend(adv_blockers)

    stock_browser_median = statistics.median(stock_browser_peaks) if stock_browser_peaks else None
    sharing_browser_median = statistics.median(sharing_browser_peaks) if sharing_browser_peaks else None
    stock_gpu_median = statistics.median(stock_gpu_peaks) if stock_gpu_peaks else None
    sharing_gpu_median = statistics.median(sharing_gpu_peaks) if sharing_gpu_peaks else None

    all_compared_have_browser_peaks = (
        stock_ok_count > 0
        and sharing_ok_count > 0
        and len(stock_browser_peaks) == stock_ok_count
        and len(sharing_browser_peaks) == sharing_ok_count
    )
    if stock_ok_count > 0 and sharing_ok_count > 0 and not all_compared_have_browser_peaks:
        savings_mib = None
        reduction_fraction = None
    else:
        savings_mib = (
            round(stock_browser_median - sharing_browser_median, 2)
            if stock_browser_median is not None and sharing_browser_median is not None
            else None
        )
        reduction_fraction = (
            round(savings_mib / stock_browser_median, 4)
            if savings_mib is not None and stock_browser_median and stock_browser_median > 0
            else None
        )

    consistent_verified_sampler = len(samplers) == 1 and missing_sampler_count == 0

    # Strictly separate capacity_win vs efficiency_only vs diagnostic_only vs falsified.
    capacity_win_claimed = False
    if blockers:
        classification = "falsified"
    elif stock_oom_count > 0 and stock_ok_count > 0:
        diagnostic_reasons.append("inconsistent_stock_oom_and_complete")
        classification = "diagnostic_only"
    elif stock_oom_count > 0 and stock_ok_count == 0:
        if stock_oom_count < MIN_REPEATED_RUNS:
            diagnostic_reasons.append(f"stock_oom_below_repeat_floor:{stock_oom_count}_lt_{MIN_REPEATED_RUNS}")
        if sharing_canonical_ok_count < MIN_REPEATED_RUNS:
            diagnostic_reasons.append(
                f"sharing_ok_below_repeat_floor:{sharing_canonical_ok_count}_lt_{MIN_REPEATED_RUNS}"
            )
        if not consistent_verified_sampler:
            diagnostic_reasons.append("missing_verified_memory_sampler")
        diagnostic_reasons.extend(adv_diag)
        if not diagnostic_reasons and adv_status == "passed":
            classification = "capacity_win"
            capacity_win_claimed = True
        else:
            classification = "diagnostic_only"
    elif stock_ok_count > 0 and sharing_ok_count > 0:
        # Both stock and sharing succeeded -> NEVER a capacity win; evaluate efficiency_only.
        if not all_compared_have_browser_peaks:
            diagnostic_reasons.append(
                f"missing_browser_peak_on_compared_runs:stock={len(stock_browser_peaks)}_of_{stock_ok_count},sharing={len(sharing_browser_peaks)}_of_{sharing_ok_count}"
            )
            classification = "diagnostic_only"
        elif not consistent_verified_sampler:
            diagnostic_reasons.append("missing_verified_memory_sampler")
            classification = "diagnostic_only"
        elif savings_mib is None or savings_mib <= 0:
            blockers.append(f"no_memory_efficiency_reduction:savings_mib={savings_mib}")
            classification = "falsified"
        else:
            diagnostic_reasons.extend(adv_diag)
            classification = "efficiency_only"
    else:
        diagnostic_reasons.append("inconclusive_stock_vs_sharing_mix")
        classification = "diagnostic_only"

    return {
        "schema": SCHEMA_VERSION,
        "classification": classification,
        "capacityWinClaimed": capacity_win_claimed,
        "efficiencyClaimOnly": classification == "efficiency_only",
        "throughputEfficiencyClaimed": False,
        "memorySamplers": sorted(samplers),
        "stockSummary": {
            "runs": len(stock_receipts),
            "verifiedOomRuns": stock_oom_count,
            "timeoutRuns": stock_timeout_count,
            "completedRuns": stock_ok_count,
            "medianBrowserPeakMiB": stock_browser_median,
            "medianGpuPeakMiB": stock_gpu_median,
        },
        "sharingSummary": {
            "runs": len(sharing_receipts),
            "completedRuns": sharing_ok_count,
            "canonicalCorrectRuns": sharing_canonical_ok_count,
            "medianBrowserPeakMiB": sharing_browser_median,
            "medianGpuPeakMiB": sharing_gpu_median,
            "medianJoinedBytes": int(statistics.median(sharing_joined_bytes)) if sharing_joined_bytes else None,
        },
        "efficiencySavingsMiB": savings_mib,
        "efficiencyReductionFraction": reduction_fraction,
        "adversarialStatus": adv_status,
        "adversarialSummary": adv_summary,
        "blockers": blockers,
        "diagnosticReasons": diagnostic_reasons,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stock", type=Path, nargs="+", required=True, help="Stock/control receipt JSON files")
    parser.add_argument("--sharing", type=Path, nargs="+", required=True, help="Upload-sharing receipt JSON files")
    parser.add_argument("--adversarial", type=Path, default=None, help="Adversarial isolation/timing receipt JSON")
    parser.add_argument("--min-joined-bytes", type=int, default=1, help="Minimum joined upload bytes floor")
    parser.add_argument("--out", type=Path, default=None, help="Optional output JSON path")
    args = parser.parse_args()

    stock = [json.loads(p.read_text(encoding="utf-8")) for p in args.stock]
    sharing = [json.loads(p.read_text(encoding="utf-8")) for p in args.sharing]
    adv = json.loads(args.adversarial.read_text(encoding="utf-8")) if args.adversarial else None
    report = evaluate_e1(stock, sharing, adversarial=adv, min_joined_bytes=args.min_joined_bytes)
    rendered = json.dumps(report, indent=2) + "\n"
    if args.out:
        args.out.write_text(rendered, encoding="utf-8")
    print(rendered, end="")
    return 1 if report["classification"] == "falsified" else 0


if __name__ == "__main__":
    raise SystemExit(main())
