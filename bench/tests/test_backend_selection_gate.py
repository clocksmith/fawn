#!/usr/bin/env python3
"""Tests for backend selection gate CLI behavior."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[2]
GATE_PATH = REPO_ROOT / "bench" / "gates" / "backend_selection_gate.py"


def test_missing_report_fails_without_traceback() -> None:
    result = subprocess.run(
        [
            sys.executable,
            str(GATE_PATH),
            "--report",
            "bench/out/missing-backend-selection-report.json",
        ],
        cwd=REPO_ROOT,
        check=False,
        capture_output=True,
        text=True,
    )

    combined_output = result.stdout + result.stderr
    assert result.returncode == 1
    assert "FAIL: backend selection gate input error:" in result.stdout
    assert "Traceback" not in combined_output


@pytest.mark.parametrize(
    ("lane", "backend", "extra", "passes"),
    [
        ("metal_doe_comparable", "doe_c_metal", {}, True),
        ("metal_dawn_release", "dawn_c_metal", {}, True),
        ("metal_doe_comparable", "doe_metal", {"selectionPolicyHash": "policy"}, True),
        # The retired Zig CLI chose its backend by policy and had to name it.
        ("metal_doe_comparable", "doe_metal", {}, False),
        ("vulkan_doe_comparable", "doe_c_metal", {}, False),
        ("metal_dawn_release", "doe_c_metal", {}, False),
        ("metal_doe_comparable", "doe_c_metal", {"fallbackUsed": True}, False),
    ],
)
def test_lane_accepts_only_its_product_and_api(
    tmp_path: Path, lane: str, backend: str, extra: dict, passes: bool
) -> None:
    trace_meta = {
        "backendId": backend, "backendSelectionReason": "fixed_backend", "fallbackUsed": False, **extra,
    }
    samples = [{"returnCode": 0, "traceMeta": trace_meta}]
    report = tmp_path / "report.json"
    report.write_text(
        json.dumps({"workloads": [{"id": "w", "baseline": {"commandSamples": samples}}]}), encoding="utf-8"
    )
    result = subprocess.run(
        [sys.executable, str(GATE_PATH), "--report", str(report), "--lane", lane],
        cwd=REPO_ROOT, check=False, capture_output=True, text=True,
    )
    assert (result.returncode == 0) is passes, result.stdout + result.stderr
