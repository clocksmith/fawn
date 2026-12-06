import copy
from contextlib import redirect_stdout
from io import StringIO
import json
import sys
import unittest
from unittest.mock import patch

import ledger


class AcceptanceLedgerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = ledger.read_json(ledger.CATALOG)
        cls.evidence = ledger.read_json(ledger.HERE / "observations.json")

    def test_removed_upstream_row_fails_offline_verification(self):
        damaged = copy.deepcopy(self.catalog)
        damaged["domains"]["w3c-webidl"].pop()
        with self.assertRaisesRegex(ValueError, "inventory content"):
            ledger.validate(damaged, self.evidence)

    def test_passing_cases_cannot_move_between_cts_revisions(self):
        damaged = copy.deepcopy(self.evidence)
        observation = next(
            p
            for p in damaged["observations"]
            if p["entries"][0].startswith("cts-release/")
        )
        observation["result"]["ctsRevision"] = ledger.VENDORED_CTS
        with self.assertRaisesRegex(ValueError, "revision differs"):
            ledger.validate(self.catalog, damaged)

    def test_acceptance_needs_an_executed_observation_on_the_selected_tuple(self):
        damaged = copy.deepcopy(self.evidence)
        observation = next(
            p
            for p in damaged["observations"]
            if p["id"] == "macos-swiftshader-three-compute-kernels"
        )
        damaged["accepted"].append(
            {
                "entry": observation["entries"][0],
                "tuple": "bun/windows-x64/d3d12-hardware",
                "scope": "test",
                "receipt": observation["files"][0],
                "observation": observation["id"],
            }
        )
        with self.assertRaisesRegex(ValueError, "matching executed entry and tuple"):
            ledger.validate(self.catalog, damaged)

    def test_sweep_never_counts_skipped_cases_as_a_complete_pass(self):
        evidence = copy.deepcopy(self.evidence)
        source = evidence["releaseSweeps"][0]
        receipt = ledger.read_json(ledger.HERE / source["file"])
        skipped = next(row for row in receipt["suites"] if row.get("skips", 0))
        skipped["status"] = "passed"
        raw = json.dumps(receipt).encode()
        source["sha256"] = ledger.digest(raw)
        with patch.object(ledger.Path, "read_bytes", return_value=raw):
            with self.assertRaisesRegex(ValueError, "suite status differs"):
                ledger.release_sweep_rows(self.catalog, evidence)

    def test_sweep_evidence_is_bound_to_its_software_adapter(self):
        evidence = copy.deepcopy(self.evidence)
        evidence["releaseSweeps"][0]["tuple"] = "bun/macos-arm64/vulkan-hardware"
        with self.assertRaisesRegex(ValueError, "sweep identity differs"):
            ledger.release_sweep_rows(self.catalog, evidence)

    def test_complete_cts_suite_keeps_other_backend_and_whole_api_open(self):
        query = ["--domain", "cts-release", "--find", "operation,queue,writeBuffer"]
        for backend, observed in [
            ("vulkan-software", True),
            ("vulkan-hardware", False),
        ]:
            out = StringIO()
            with (
                patch.object(
                    sys,
                    "argv",
                    ["ledger", *query, "--tuple", "bun/macos-arm64/" + backend],
                ),
                redirect_stdout(out),
            ):
                ledger.main()
            row = json.loads(out.getvalue())
            self.assertEqual(row["acceptance"], "open")
            self.assertEqual(bool(row["observations"]), observed)


if __name__ == "__main__":
    unittest.main()
