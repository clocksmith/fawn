#!/usr/bin/env python3
"""The gates that scan every tracked file must notice an empty, partial or unreadable scan."""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
HYGIENE = "scripts/check-publication-hygiene.mjs"
LEAK = "bench/gates/doe_private_strategy_leak_gate.py"
CEREBRAS = "bench/gates/cerebras_artifact_gate.py"
PRIVATE_HOME = "/" + "Users/someone/project"
PRIVATE_LINK = "ouro" + "boros/docs/plan.md"


class RepositoryScanGateTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.git("init", "-q")

    def git(self, *arguments: str) -> None:
        subprocess.run(["git", *arguments], cwd=self.root, check=True)

    def track(self, name: str, text: str) -> None:
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        self.git("add", "-f", name)

    def run_gate(self, name: str, folder: str = ".") -> subprocess.CompletedProcess[str]:
        """Run an untracked copy of the gate, so that it scans only the fixture."""
        copy = self.root / name
        copy.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(REPO_ROOT / name, copy)
        runner = "node" if name.endswith(".mjs") else sys.executable
        return subprocess.run([runner, str(copy)], cwd=self.root / folder, check=False,
                              capture_output=True, text=True)

    def test_an_empty_repository_is_not_a_pass(self) -> None:
        for gate in (HYGIENE, LEAK, CEREBRAS):
            self.assertEqual(self.run_gate(gate).returncode, 1, gate)

    def test_a_clean_repository_passes(self) -> None:
        self.track("runtime/c/unit.c", "int unit;\n")
        for gate in (HYGIENE, LEAK, CEREBRAS):
            result = self.run_gate(gate)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_hygiene_scans_the_repository_from_any_folder(self) -> None:
        self.track("docs/clean.md", "clean\n")
        self.track("notes.md", PRIVATE_HOME + "\n")
        result = self.run_gate(HYGIENE, "docs")
        self.assertEqual(result.returncode, 1)
        self.assertIn("notes.md:1", result.stdout)

    def test_leak_gate_reads_files_of_every_kind(self) -> None:
        for name in ("runtime/c/unit.c", "runtime/c/unit.h", "Makefile", "notes"):
            self.track(name, f"// see {PRIVATE_LINK}\n")
        result = self.run_gate(LEAK)
        self.assertEqual(result.returncode, 1)
        self.assertIn("4 violation(s)", result.stderr)

    def test_every_leak_rule_still_matches(self) -> None:
        lines = [PRIVATE_LINK, "our Mo" + "at", "Infrastructure-domin" + "ance", "Go To Mark" + "et",
                 "Pilot out" + "reach"]
        for number, line in enumerate(lines):
            self.track(f"note{number}.md", line + "\n")
        self.assertIn("5 violation(s)", self.run_gate(LEAK).stderr)

    def test_leak_gate_reports_a_file_it_cannot_read(self) -> None:
        self.track("kept.md", "clean\n")
        self.track("lost.md", "clean\n")
        (self.root / "lost.md").rename(self.root / "elsewhere")
        result = self.run_gate(LEAK)
        self.assertEqual(result.returncode, 1)
        self.assertIn("lost.md", result.stderr)

    def test_cerebras_gate_names_a_tracked_sdk_artifact(self) -> None:
        self.track("bench/fabric/core.elf", "x")
        result = self.run_gate(CEREBRAS)
        self.assertEqual(result.returncode, 1)
        self.assertIn("core.elf", result.stdout)


if __name__ == "__main__":
    unittest.main()
