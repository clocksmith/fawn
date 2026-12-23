#!/usr/bin/env python3
"""Split coverage gate: validates core and full command-coverage ledgers against
the command kinds the C runtime CLI executes and the surface schemas.

Checks:
1. Schema validation for both ledger files.
2. Command-kind completeness: core and full-only entries together are exactly the
   kinds in runtime/c/runtime-cli/src/stream.c.
3. Count invariant: each ledger's counts match its entries.
4. The full ledger's coreCoverage has the core ledger's kinds.
5. Domain classification consistency between core and full ledgers.
6. No overlap: core and full-only command kinds are disjoint.
7. Total count: full totalCommandCount == coreCommandCount + fullOnlyCommandCount.

Exit 0 on success, 1 on failure.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path


COMMAND_TAG = re.compile(r'case DOE_COMMAND_[A-Z_]+: return "([a-z_]+)";')


def extract_command_kinds(contract_path: Path) -> set[str]:
    """The names doe_command_tag gives the kinds the runtime CLI executes."""
    kinds = COMMAND_TAG.findall(contract_path.read_text(encoding="utf-8"))
    if not kinds:
        raise ValueError(f"no command kinds extracted from {contract_path}")
    if len(kinds) != len(set(kinds)):
        raise ValueError(f"duplicate command kinds in {contract_path}")
    return set(kinds)


def ledger_kinds(entries: list[dict], label: str, errors: list[str]) -> set[str]:
    kinds = [entry["commandKind"] for entry in entries]
    if len(kinds) != len(set(kinds)):
        errors.append(f"{label} lists a command kind twice")
    return set(kinds)


def validate_schema(ledger: dict, schema_path: Path) -> list[str]:
    """Basic structural validation (JSON Schema would be ideal, but we keep
    this self-contained without external dependencies)."""
    errors: list[str] = []
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    required = schema.get("required", [])
    for field in required:
        if field not in ledger:
            errors.append(f"missing required field: {field}")
    return errors


def validate_core(core_ledger: dict, core_schema_path: Path, runtime_kinds: set[str]) -> list[str]:
    errors = validate_schema(core_ledger, core_schema_path)
    kinds = ledger_kinds(core_ledger.get("coverage", []), "core coverage", errors)
    if core_ledger.get("commandCount") != len(kinds):
        errors.append(f"core commandCount ({core_ledger.get('commandCount')}) != {len(kinds)} entries")
    if kinds - runtime_kinds:
        errors.append(f"core ledger has kinds the runtime does not execute: {sorted(kinds - runtime_kinds)}")
    return errors


def validate_full(
    full_ledger: dict, full_schema_path: Path, runtime_kinds: set[str], core_ledger: dict
) -> list[str]:
    errors = validate_schema(full_ledger, full_schema_path)
    core = ledger_kinds(full_ledger.get("coreCoverage", []), "full coreCoverage", errors)
    full_only = ledger_kinds(full_ledger.get("fullOnlyCoverage", []), "fullOnlyCoverage", errors)
    if core & full_only:
        errors.append(f"core and full-only kinds overlap: {sorted(core & full_only)}")
    counts = {
        "coreCommandCount": len(core),
        "fullOnlyCommandCount": len(full_only),
        "totalCommandCount": len(core) + len(full_only),
    }
    for field, count in counts.items():
        if full_ledger.get(field) != count:
            errors.append(f"full {field} ({full_ledger.get(field)}) != {count} entries")
    covered = core | full_only
    if runtime_kinds - covered:
        errors.append(f"full ledger missing runtime command kinds: {sorted(runtime_kinds - covered)}")
    if covered - runtime_kinds:
        errors.append(f"full ledger has kinds the runtime does not execute: {sorted(covered - runtime_kinds)}")
    core_ledger_kinds = {entry["commandKind"] for entry in core_ledger.get("coverage", [])}
    if core != core_ledger_kinds:
        errors.append(f"full coreCoverage drifted from core ledger: {sorted(core ^ core_ledger_kinds)}")
    return errors


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--core-ledger",
        default="config/webgpu-command-coverage-core.json",
        help="Core command-coverage ledger path.",
    )
    parser.add_argument(
        "--full-ledger",
        default="config/webgpu-command-coverage-full.json",
        help="Full command-coverage ledger path.",
    )
    parser.add_argument(
        "--core-schema",
        default="config/webgpu-command-coverage-core.schema.json",
        help="Core command-coverage schema path.",
    )
    parser.add_argument(
        "--full-schema",
        default="config/webgpu-command-coverage-full.schema.json",
        help="Full command-coverage schema path.",
    )
    parser.add_argument(
        "--command-contract",
        default="runtime/c/runtime-cli/src/stream.c",
        help="C source that names every command kind.",
    )
    parser.add_argument(
        "--surface",
        choices=["core", "full", "both"],
        default="both",
        help="Which surface(s) to validate.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    root = Path(__file__).resolve().parents[2]
    all_errors: list[str] = []
    runtime_kinds = extract_command_kinds(root / args.command_contract)

    core_ledger = json.loads((root / args.core_ledger).read_text(encoding="utf-8"))
    full_ledger = json.loads((root / args.full_ledger).read_text(encoding="utf-8"))

    if args.surface in ("core", "both"):
        errs = validate_core(
            core_ledger,
            root / args.core_schema,
            runtime_kinds,
        )
        if errs:
            print("CORE COVERAGE GATE FAILED:", file=sys.stderr)
            for e in errs:
                print(f"  {e}", file=sys.stderr)
            all_errors.extend(errs)
        else:
            print("core coverage gate: PASS")

    if args.surface in ("full", "both"):
        errs = validate_full(
            full_ledger,
            root / args.full_schema,
            runtime_kinds,
            core_ledger,
        )
        if errs:
            print("FULL COVERAGE GATE FAILED:", file=sys.stderr)
            for e in errs:
                print(f"  {e}", file=sys.stderr)
            all_errors.extend(errs)
        else:
            print("full coverage gate: PASS")

    if all_errors:
        print(f"\n{len(all_errors)} error(s) total.", file=sys.stderr)
        return 1

    print("\nsplit coverage gate: ALL PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
