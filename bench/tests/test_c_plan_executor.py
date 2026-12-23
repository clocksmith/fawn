#!/usr/bin/env python3
"""Plan dry runs of the C CLIs: doe-c-runtime and its Dawn build, dawn-c-runtime."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
CLI_DIR = REPO_ROOT / "runtime" / "c" / "runtime-cli"
WORKLOAD = "inference_gemma3_270m_prefill_32tok"
PLAN_PATH = REPO_ROOT / "bench" / "plans" / "generated" / f"{WORKLOAD}.plan.json"
PLAN_SHA256 = "0d3316fab695566c11da52e44bdfcbaa366d082c8d9449802f32dd423a23b981"
API, VENDOR, FAMILY, DAWN_BACKEND = (
    ("metal", "apple", "m3", "dawn_c_metal")
    if sys.platform == "darwin"
    else ("vulkan", "amd", "gfx11", "dawn_direct_vulkan")
)
PROFILE = ("--vendor", VENDOR, "--api", API, "--family", FAMILY, "--driver", "1.0.0")
DAWN_LIBRARY = Path(
    os.environ.get("DAWN_LIBRARY")
    or REPO_ROOT / "bench" / "vendor" / "dawn" / "out" / "Release"
    / ("libwebgpu_dawn.dylib" if sys.platform == "darwin" else "libwebgpu_dawn.so")
)


@unittest.skipUnless(
    os.environ.get("DOE_NATIVE_TESTS") == "1",
    "set DOE_NATIVE_TESTS=1 to build and run the C CLIs",
)
class PlanDryRunTests(unittest.TestCase):
    def build(self, target: str) -> None:
        result = subprocess.run(
            ["make", "-C", str(CLI_DIR), target, f"DAWN_LIBRARY={DAWN_LIBRARY}"], capture_output=True, text=True, check=False
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def dry_run(
        self, binary: str, lane: str, workdir: Path, workload: str = WORKLOAD
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [
                str(CLI_DIR / "bin" / binary),
                "--plan", str(PLAN_PATH),
                "--workload", workload,
                "--trace-meta", str(workdir / "meta.json"),
                "--trace-jsonl", str(workdir / "rows.jsonl"),
                *PROFILE,
                "--backend-lane", lane,
                "--dry-run",
            ],
            cwd=REPO_ROOT, capture_output=True, text=True, check=False,
        )

    def check_dry_run(self, binary: str, backend: str, lane: str) -> None:
        with tempfile.TemporaryDirectory(prefix="doe-plan-dry-run-") as tmpdir:
            workdir = Path(tmpdir)
            result = self.dry_run(binary, lane, workdir)
            self.assertEqual(result.returncode, 0, result.stderr)
            meta = json.loads((workdir / "meta.json").read_text(encoding="utf-8"))
            rows = [
                json.loads(line)
                for line in (workdir / "rows.jsonl").read_text(encoding="utf-8").splitlines()
            ]
            mismatch = self.dry_run(binary, lane, workdir, workload="wrong_workload")

        self.assertEqual(meta["module"], binary)
        self.assertEqual(meta["executionBackend"], backend)
        self.assertEqual(meta["backendLane"], lane)
        self.assertEqual(meta["queueSyncMode"], "per-command")
        self.assertEqual(meta["executionRowCount"], 35)
        self.assertEqual(meta["executionSuccessCount"], 35)
        self.assertEqual(meta["executionDispatchCount"], 18)
        self.assertEqual(meta["executionSubmitCount"], 0)
        self.assertEqual(meta["hostPlanArtifactHash"], PLAN_SHA256)
        self.assertEqual(meta["hostPlanArtifactPath"], str(PLAN_PATH))
        self.assertEqual(len(rows), 35)
        self.assertEqual((rows[0]["command"], rows[-1]["command"]), ("buffer_write", "kernel_dispatch"))
        self.assertEqual(rows[0]["semanticStage"], "runtime_plan")
        self.assertEqual(
            (rows[0]["semanticOpId"], rows[-1]["semanticOpId"]), ("step-000000", "step-000034")
        )
        self.assertEqual({row["executionStatusCode"] for row in rows}, {"dry_run"})
        self.assertEqual(rows[-1]["executionSubmitCount"], 0)
        self.assertNotEqual(mismatch.returncode, 0)
        self.assertIn("is not --workload wrong_workload", mismatch.stderr)

    def test_doe(self) -> None:
        self.build("bench-bin")
        self.check_dry_run("doe-c-runtime", f"doe_c_{API}", f"{API}_doe_comparable")

    @unittest.skipUnless(DAWN_LIBRARY.is_file(), "needs a Dawn build; DAWN_LIBRARY names another one")
    def test_dawn(self) -> None:
        self.build("bench-bin-dawn")
        self.check_dry_run("dawn-c-runtime", DAWN_BACKEND, f"{API}_dawn_release")


if __name__ == "__main__":
    unittest.main()
