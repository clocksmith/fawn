#!/usr/bin/env python3
"""Tests for receipt-first benchmark CLI behavior."""

from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest import mock


REPO_ROOT = Path(__file__).resolve().parents[2]
BENCH_ROOT = REPO_ROOT / "bench"
for _path_entry in (str(REPO_ROOT), str(BENCH_ROOT)):
    if _path_entry not in sys.path:
        sys.path.insert(0, _path_entry)

from bench import cli as cli_mod  # noqa: E402
from bench.native_compare_modules import run_receipts_from_config as run_config_mod  # noqa: E402


class ReceiptFirstCliTests(unittest.TestCase):
    def test_run_config_emits_one_side_receipt_without_execution(self) -> None:
        with tempfile.TemporaryDirectory(prefix="doe-run-config-") as tmpdir:
            tmp = Path(tmpdir)
            workspace = tmp / "workspace"
            report_out = tmp / "unused.compare.json"
            rc = run_config_mod.main(
                [
                    "--config",
                    "bench/native-compare/compare.config.amd.vulkan.gemma270m.node-package.ir.json",
                    "--side",
                    "baseline",
                    "--emit-shell",
                    "--workspace",
                    str(workspace),
                    "--out",
                    str(report_out),
                    "--no-timestamp-output",
                ]
            )
            self.assertEqual(rc, 0)
            artifacts = sorted(
                (workspace / "run-artifacts" / "doe_gpu_node_package").glob("*.run.json")
            )
            self.assertEqual(len(artifacts), 1)
            receipt = json.loads(artifacts[0].read_text(encoding="utf-8"))
            self.assertFalse(receipt["execution"]["success"])
            self.assertEqual(receipt["execution"]["timedSampleCount"], 0)
            self.assertEqual(receipt["execution"]["returnCodes"], [1])
            self.assertEqual(receipt["execution"]["aggregates"]["measuredMs"]["count"], 0)

    def _run_config(self, config: str, *extra: str) -> int:
        with tempfile.TemporaryDirectory(prefix="doe-run-config-") as tmpdir:
            return run_config_mod.main(
                ["--config", f"bench/native-compare/{config}", "--side", "baseline", "--no-timestamp-output"]
                + ["--workspace", f"{tmpdir}/workspace", "--out", f"{tmpdir}/unused.compare.json", *extra]
            )

    def test_run_config_refuses_a_plan_side_against_a_commands_side(self) -> None:
        resolve = run_config_mod.executor_registry_mod.resolve_executor_command_template

        def swap_comparison(executor_id: str) -> str:
            return "runner --commands {commands}" if executor_id == "node_webgpu_package" else resolve(executor_id)

        config = "compare.config.amd.vulkan.gemma270m.node-package.ir.json"
        with mock.patch.object(run_config_mod.executor_registry_mod, "resolve_executor_command_template", swap_comparison):
            with self.assertRaisesRegex(ValueError, "baseline=plan, comparison=commands"):
                self._run_config(config, "--emit-shell")

    def test_run_config_refuses_a_backend_that_the_host_cannot_run(self) -> None:
        with mock.patch.object(run_config_mod.workload_validation_mod.platform, "system", return_value="Darwin"):
            with self.assertRaisesRegex(ValueError, "host/backend policy violation on Darwin"):
                self._run_config("compare.config.amd.vulkan.smoke.json")

    def test_compare_config_shortcut_is_rejected(self) -> None:
        stderr = io.StringIO()
        with mock.patch.object(
            sys,
            "argv",
            [
                "bench/cli.py",
                "compare",
                "--config",
                "bench/native-compare/compare.config.example.json",
            ],
        ):
            with redirect_stderr(stderr):
                rc = cli_mod.main()
        self.assertEqual(rc, 1)
        message = stderr.getvalue()
        self.assertIn("config-backed inline compare has been removed", message)
        self.assertIn("run-config --config", message)


if __name__ == "__main__":
    unittest.main()
