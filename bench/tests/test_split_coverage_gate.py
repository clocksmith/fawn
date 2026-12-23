from copy import deepcopy
import json
from pathlib import Path

import pytest

from bench.gates.split_coverage_gate import extract_command_kinds, validate_core, validate_full

ROOT = Path(__file__).resolve().parents[2]
CORE_SCHEMA = ROOT / "config/webgpu-command-coverage-core.schema.json"
FULL_SCHEMA = ROOT / "config/webgpu-command-coverage-full.schema.json"


def ledgers() -> tuple[dict, dict, set[str]]:
    core = json.loads((ROOT / "config/webgpu-command-coverage-core.json").read_text(encoding="utf-8"))
    full = json.loads((ROOT / "config/webgpu-command-coverage-full.json").read_text(encoding="utf-8"))
    return core, full, extract_command_kinds(ROOT / "runtime/c/runtime-cli/src/stream.c")


def test_ledgers_match_the_runtime() -> None:
    core, full, kinds = ledgers()
    assert validate_core(core, CORE_SCHEMA, kinds) == []
    assert validate_full(full, FULL_SCHEMA, kinds, core) == []


def test_extracts_only_command_tags(tmp_path: Path) -> None:
    source = tmp_path / "stream.c"
    source.write_text(
        '    {"buffer_upload", DOE_COMMAND_UPLOAD},\n'
        '    case DOE_COMMAND_UPLOAD: return "upload";\n'
        '    case DOE_COMMAND_RENDER_DRAW: return "render_draw";\n',
        encoding="utf-8",
    )
    assert extract_command_kinds(source) == {"upload", "render_draw"}
    source.write_text("", encoding="utf-8")
    with pytest.raises(ValueError, match="no command kinds"):
        extract_command_kinds(source)


def test_rejects_kinds_missing_from_either_side() -> None:
    core, full, kinds = ledgers()
    assert any("missing runtime command kinds: ['new_kind']" in error
               for error in validate_full(full, FULL_SCHEMA, kinds | {"new_kind"}, core))
    assert any("does not execute: ['upload']" in error
               for error in validate_core(core, CORE_SCHEMA, kinds - {"upload"}))


def test_rejects_count_overlap_and_core_drift() -> None:
    core, full, kinds = ledgers()
    changed = deepcopy(full)
    changed["fullOnlyCoverage"].append(changed["coreCoverage"].pop())
    errors = "\n".join(validate_full(changed, FULL_SCHEMA, kinds, core))
    assert "coreCommandCount" in errors and "drifted from core ledger" in errors
    changed = deepcopy(full)
    changed["fullOnlyCoverage"].append(changed["coreCoverage"][0])
    assert any("overlap" in error for error in validate_full(changed, FULL_SCHEMA, kinds, core))
