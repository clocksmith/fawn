#!/usr/bin/env python3
"""Validate the Doe dylib proc surface required by Chromium forced-Doe mode."""

from __future__ import annotations

import argparse
import ctypes
import json
import re
import sys
from pathlib import Path, PurePosixPath
from typing import Any


try:
    from bench.tools._repo_import import ensure_repo_root
except ModuleNotFoundError:
    from _repo_import import ensure_repo_root

REPO_ROOT = ensure_repo_root(__file__)
from bench.lib.bench_utils import load_json_object as load_json

DEFAULT_CONFIG = "config/doe-chromium-proc-surface.c.json"
PROC_TABLE_PATTERN = re.compile(
    r"\s+WGPUProc(?P<suffix>[A-Za-z0-9]+)\s+(?P<field>[a-zA-Z0-9_]+)(?:\s*=\s*nullptr)?;"
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--config",
        default=DEFAULT_CONFIG,
        help="Doe Chromium proc-surface config, repo-relative or absolute.",
    )
    parser.add_argument(
        "--library",
        default="",
        help="Optional Doe WebGPU library path override, repo-relative or absolute.",
    )
    parser.add_argument(
        "--root",
        default=str(REPO_ROOT),
        help="Repository root used to resolve repo-relative paths.",
    )
    parser.add_argument(
        "--require-ready",
        action="store_true",
        help="Exit non-zero when the library is missing or lacks required symbols.",
    )
    parser.add_argument("--table-header", default="", help="Explicit pinned generated Dawn table header for this build.")
    parser.add_argument("--json", action="store_true", dest="emit_json")
    return parser.parse_args()


def safe_repo_path(path_text: str) -> bool:
    path = PurePosixPath(path_text)
    return bool(path_text) and not path.is_absolute() and ".." not in path.parts


def resolve_path(root: Path, path_text: str) -> Path | None:
    raw = Path(path_text)
    if raw.is_absolute():
        return raw
    if not safe_repo_path(path_text):
        return None
    return root.joinpath(*PurePosixPath(path_text).parts)


def check_row(
    check_id: str,
    status: str,
    message: str,
    *,
    required: bool = True,
    symbol: str | None = None,
    domain: str | None = None,
    path: str | None = None,
    resolved_path: str | None = None,
) -> dict[str, Any]:
    row: dict[str, Any] = {
        "checkId": check_id,
        "status": status,
        "required": required,
        "message": message,
    }
    if symbol is not None:
        row["symbol"] = symbol
    if domain is not None:
        row["domain"] = domain
    if path is not None:
        row["path"] = path
    if resolved_path is not None:
        row["resolvedPath"] = resolved_path
    return row


def load_ctypes_library(library_path: Path) -> tuple[Any | None, str | None]:
    try:
        library = ctypes.CDLL(str(library_path))
    except OSError as exc:
        return None, str(exc)
    return library, None


class WGPUStringView(ctypes.Structure):
    _fields_ = [("data", ctypes.c_char_p), ("length", ctypes.c_size_t)]


def parse_dawn_proc_table_symbols(header_path: Path) -> tuple[list[str], str | None]:
    try:
        text = header_path.read_text(encoding="utf-8")
    except OSError as exc:
        return [], str(exc)
    symbols: list[str] = []
    seen: set[str] = set()
    for match in PROC_TABLE_PATTERN.finditer(text):
        symbol = f"wgpu{match.group('suffix')}"
        if symbol in seen:
            continue
        seen.add(symbol)
        symbols.append(symbol)
    if not symbols:
        return [], "DawnProcTable header did not contain WGPUProc fields"
    return symbols, None


def bootstrap_ctypes_instance(library: Any) -> tuple[bool, str]:
    try:
        create_instance = library.wgpuCreateInstance
        release_instance = library.wgpuInstanceRelease
    except AttributeError as exc:
        return False, f"missing instance lifecycle proc: {exc}"

    create_instance.argtypes = [ctypes.c_void_p]
    create_instance.restype = ctypes.c_void_p
    release_instance.argtypes = [ctypes.c_void_p]
    release_instance.restype = None

    instance = create_instance(None)
    if not instance:
        return False, "wgpuCreateInstance returned null"
    release_instance(instance)
    return True, "Doe WGPU instance created and released"


def main() -> int:
    from bench.tools.chromium_c_proc_surface import check

    args = parse_args()
    root = Path(args.root).resolve()
    config_path = resolve_path(root, args.config)
    if config_path is None:
        raise SystemExit("config path must be repo-relative or absolute without parent traversal")
    payload = load_json(config_path)
    if args.table_header:
        payload["wireProcTable"]["tableHeaderPath"] = args.table_header
    report = check(
        payload,
        root=root,
        config_path_text=args.config,
        library_override=args.library,
    )
    if args.emit_json:
        print(json.dumps(report, indent=2))
    elif report["status"] == "pass":
        print("PASS: C selector CPU prerequisites; ABI and GPU/browser qualification are separate")
    else:
        print("BLOCKED: Doe Chromium proc surface is not ready")
        for check_id in report["missingRequired"]:
            print(f"- {check_id}")
    return 1 if args.require_ready and report["status"] != "pass" else 0


if __name__ == "__main__":
    sys.exit(main())
