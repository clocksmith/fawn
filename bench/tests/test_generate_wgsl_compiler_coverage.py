#!/usr/bin/env python3
"""Tests for the generated WGSL compiler coverage ledger."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from bench.gates import wgsl_compiler_coverage_gate as gate
from bench.tools import generate_wgsl_compiler_coverage as coverage


class WgslCompilerCoverageTests(unittest.TestCase):
    def test_spirv_report_requires_subgroup_coverage(self) -> None:
        passed, reason = coverage.spirv_report_pass({
            "passed": 10,
            "failed": 0,
            "discovered": {
                "validated": 4,
                "validationFailed": 0,
                "emitSkipped": 0,
                "subgroupValidated": 0,
                "subgroupSkipped": 0,
            },
        })
        self.assertFalse(passed)
        self.assertIn("no subgroup", reason)

    def test_spirv_report_counts_only_for_the_emitter_that_made_it(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            emitter, validator, report = root / "emit", root / "spirv-val", root / "report.json"
            emitter.write_bytes(b"emitter")
            validator.write_bytes(b"validator")
            payload = {
                "passed": 0,
                "failed": 0,
                "discovered": {
                    "validated": 2,
                    "validationFailed": 0,
                    "emitSkipped": 0,
                    "subgroupValidated": 1,
                    "subgroupSkipped": 0,
                },
            }
            for emitter_hash, expected in ((coverage.sha256_file(emitter), True), ("0" * 64, False)):
                report.write_text(json.dumps({**payload, "emitterSha256": emitter_hash}), encoding="utf-8")
                result = coverage.validate_spirv_report({
                    "reportPath": str(report),
                    "reportSha256": coverage.sha256_file(report),
                    "emitterPath": str(emitter),
                    "validatorPath": str(validator),
                })
                self.assertIs(result["pass"], expected, result["reason"])

    def test_cts_report_rejects_zero_exit_false_pass(self) -> None:
        passed, reason, query_ids = coverage.cts_report_pass(
            {
                "summary": {
                    "identityBound": True,
                    "dryRun": False,
                    "queryCount": 1,
                    "passCount": 0,
                    "failCount": 1,
                },
                "rows": [{"id": "subgroup_add", "pass": False, "exitCode": 0}],
            },
            ["subgroup_add"],
        )
        self.assertFalse(passed)
        self.assertEqual(query_ids, ["subgroup_add"])
        self.assertIn("failing rows", reason)

    def test_workaround_scan_finds_forbidden_capability_removal(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            fixture = Path(temporary_directory) / "device_features.c"
            fixture.write_text('const name = "DOE_DISABLE_SUBGROUPS";\n', encoding="utf-8")
            matches = coverage.find_workaround_matches(
                "DOE_DISABLE_SUBGROUPS",
                [str(fixture)],
            )
        self.assertEqual(len(matches), 1)
        self.assertTrue(matches[0].endswith("device_features.c:1"))

    def test_coverage_gate_rejects_changed_artifact_hash(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            artifact = Path(temporary_directory) / "shader.spv"
            artifact.write_bytes(b"SPIR-V")
            failure = gate.artifact_failure(
                {"path": str(artifact), "sha256": "0" * 64},
                "shader",
            )
        self.assertIsNotNone(failure)
        self.assertIn("hash changed", failure)


if __name__ == "__main__":
    unittest.main()
