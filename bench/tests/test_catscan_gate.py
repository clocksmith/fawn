#!/usr/bin/env python3
"""Tests for recursive CATSCAN charter validation."""

from __future__ import annotations

import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

from bench.gates import catscan_gate as gate


REPO_ROOT = Path(__file__).resolve().parents[2]


def charter_text(
    component: str,
    *,
    parent: str,
    evidence: str,
    target: str = "Produce one governed outcome.",
) -> str:
    return f"""# CATSCAN: {component}

Parent: {parent}

## Target

{target}

## Authority

- Owns its declared component.

## Scope

- Includes files beneath this component directory.

## Contracts

- Input: [{evidence}]({evidence}).
- One governed output.

## Invariants

- Failure remains explicit.

## Acceptance

- The evidence exists.
- Evidence: [{evidence}]({evidence}).

## Non-goals

- Adjacent ownership.

## Freedom

Any mechanism is permitted if it preserves these boundaries and passes the acceptance evidence.
"""


def write_fixture(root: Path) -> None:
    (root / "evidence.txt").write_text("ok", encoding="utf-8")
    (root / "catscan.json").write_text(
        charter_text("Root", parent="none", evidence="evidence.txt"),
        encoding="utf-8",
    )
    child = root / "child"
    child.mkdir()
    (child / "evidence.txt").write_text("ok", encoding="utf-8")
    (child / "catscan.json").write_text(
        charter_text(
            "Child",
            parent="[Root](../catscan.json)",
            evidence="evidence.txt",
        ),
        encoding="utf-8",
    )
    gate.write_component_index(root, Path("docs/component-index.json"))


class CatscanGateTests(unittest.TestCase):
    def test_repository_discovery_never_walks_output(self) -> None:
        with patch.object(gate.os, "walk", side_effect=AssertionError("repository traversal")):
            paths = gate.discover_charter_paths(REPO_ROOT)
        self.assertIn(REPO_ROOT / "bench/catscan.json", paths)
        self.assertNotIn(REPO_ROOT / "bench/out/catscan.json", paths)

    def test_fixture_exclusions_are_pruned_before_descent(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "bench/out"
            output.mkdir(parents=True)
            (output / "catscan.json").write_text("not authority", encoding="utf-8")
            (root / "catscan.json").write_text("root", encoding="utf-8")
            (root / "loop").symlink_to(root, target_is_directory=True)
            visited = []
            os_walk = gate.os.walk

            def observe(*args, **kwargs):
                for entry in os_walk(*args, **kwargs):
                    visited.append(Path(entry[0]))
                    yield entry

            with patch.object(gate.os, "walk", observe):
                self.assertEqual(gate.discover_charter_paths(root), [root / "catscan.json"])
            self.assertNotIn(output, visited)
            self.assertNotIn(root / "loop", visited)

    def test_tracked_charters_and_index_pass(self) -> None:
        result = gate.evaluate_repository(
            REPO_ROOT,
            Path("docs/component-index.json"),
        )

        self.assertTrue(result["ok"], result["failures"])
        self.assertGreater(result["summary"]["charterCount"], 1)

    def test_valid_recursive_fixture_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            write_fixture(root)

            result = gate.evaluate_repository(root, Path("docs/component-index.json"))

        self.assertTrue(result["ok"], result["failures"])

    def test_child_must_name_nearest_parent(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            write_fixture(root)
            nested = root / "child" / "nested"
            nested.mkdir()
            (nested / "evidence.txt").write_text("ok", encoding="utf-8")
            (nested / "catscan.json").write_text(
                charter_text(
                    "Nested",
                    parent="[Root](../../catscan.json)",
                    evidence="evidence.txt",
                ),
                encoding="utf-8",
            )
            gate.write_component_index(root, Path("docs/component-index.json"))

            result = gate.evaluate_repository(root, Path("docs/component-index.json"))

        self.assertIn(
            "incorrect_parent_charter",
            {item["code"] for item in result["failures"]},
        )

    def test_duplicate_component_identifier_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            write_fixture(root)
            path = root / "child" / "catscan.json"
            path.write_text(
                charter_text(
                    "Root",
                    parent="[Root](../catscan.json)",
                    evidence="evidence.txt",
                ),
                encoding="utf-8",
            )
            gate.write_component_index(root, Path("docs/component-index.json"))

            result = gate.evaluate_repository(root, Path("docs/component-index.json"))

        self.assertIn(
            "duplicate_component_identifier",
            {item["code"] for item in result["failures"]},
        )

    def test_missing_required_section_fails_generation(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            write_fixture(root)
            path = root / "child" / "catscan.json"
            path.write_text(
                path.read_text(encoding="utf-8").replace("## Non-goals", "## Other"),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(ValueError, "missing_required_section"):
                gate.write_component_index(root, Path("docs/component-index.json"))

    def test_missing_acceptance_evidence_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            write_fixture(root)
            path = root / "child" / "catscan.json"
            text = path.read_text(encoding="utf-8")
            text = text.replace(
                "- Evidence: [evidence.txt](evidence.txt).",
                "- Evidence is reviewed manually.",
                1,
            )
            path.write_text(text, encoding="utf-8")

            result = gate.evaluate_repository(root, Path("docs/component-index.json"))

        self.assertIn(
            "missing_acceptance_evidence",
            {item["code"] for item in result["failures"]},
        )

    def test_missing_link_target_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            write_fixture(root)
            path = root / "child" / "catscan.json"
            path.write_text(
                path.read_text(encoding="utf-8").replace(
                    "evidence.txt", "missing.txt"
                ),
                encoding="utf-8",
            )
            gate.write_component_index(root, Path("docs/component-index.json"))

            result = gate.evaluate_repository(root, Path("docs/component-index.json"))

        self.assertIn(
            "missing_charter_link_target",
            {item["code"] for item in result["failures"]},
        )

    def test_malformed_charters_fail(self) -> None:
        evidence = "[evidence.txt](evidence.txt)"
        cases = {
            "invalid_parent_field": ("Parent: [Root](../catscan.json)", "Parent: Root"),
            "duplicate_section": ("## Freedom", "## Scope\n\n- Again.\n\n## Freedom"),
            "invalid_component_title": ("## Target", "# CATSCAN: Other\n\n## Target"),
            "invalid_charter_link": (f"- Input: {evidence}", "- Input: [out](../../outside.txt)"),
        }
        absolute = ("invalid_charter_link", (f"- Input: {evidence}", "- Input: [out](/outside.txt)"))
        for code, (old, new) in [*cases.items(), absolute]:
            with self.subTest(code=code, new=new), tempfile.TemporaryDirectory() as tmpdir:
                root = Path(tmpdir)
                write_fixture(root)
                path = root / "child" / "catscan.json"
                text = path.read_text(encoding="utf-8")
                self.assertIn(old, text)
                path.write_text(text.replace(old, new, 1), encoding="utf-8")

                result = gate.evaluate_repository(root, Path("docs/component-index.json"))

                self.assertIn(code, {item["code"] for item in result["failures"]})

    def test_missing_root_charter_or_index_fails(self) -> None:
        cases = {
            "missing_root_charter": "catscan.json",
            "missing_component_index": "docs/component-index.json",
        }
        for code, name in cases.items():
            with self.subTest(code=code), tempfile.TemporaryDirectory() as tmpdir:
                root = Path(tmpdir)
                write_fixture(root)
                (root / name).unlink()

                result = gate.evaluate_repository(root, Path("docs/component-index.json"))

                self.assertIn(code, {item["code"] for item in result["failures"]})

    def test_stale_index_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            write_fixture(root)
            index = root / "docs" / "component-index.json"
            index.write_text("stale\n", encoding="utf-8")

            result = gate.evaluate_repository(root, Path("docs/component-index.json"))

        self.assertIn(
            "stale_component_index",
            {item["code"] for item in result["failures"]},
        )

    def test_charter_word_ceiling_is_enforced(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            write_fixture(root)
            path = root / "child" / "catscan.json"
            path.write_text(
                path.read_text(encoding="utf-8")
                + "\n"
                + " ".join("excess" for _ in range(gate.MAX_WORDS)),
                encoding="utf-8",
            )

            result = gate.evaluate_repository(root, Path("docs/component-index.json"))

        self.assertIn(
            "charter_too_large",
            {item["code"] for item in result["failures"]},
        )


if __name__ == "__main__":
    unittest.main()
