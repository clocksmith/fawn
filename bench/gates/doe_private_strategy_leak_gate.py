#!/usr/bin/env python3
"""Fail the build if public Doe docs leak references to private strategy.

Doe's public docs describe what the code does, what the contracts are, and
what measurable artifact state is. Private strategy — GTM, outreach, named
prospects, competitive framing ("moat", "dominance"), cross-repo integration
plans — lives in the Ouroboros repo. Public Doe docs must not link into
`ouroboros/**` paths or adopt competitive framing, because:

  1. Public readers can't resolve those paths.
  2. Leaked prospect names and outreach timing harm commercial relationships.
  3. Competitive framing in a public engineering repo invites scrutiny that
     product-side messaging (owned by Ouroboros) is better positioned for.

The gate scans every tracked file without a NUL byte, whatever its suffix, and
fails on any forbidden pattern, on a file it cannot read and on an empty list.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

# Paths whose contents are skipped — vendor trees, browser embed, node_modules.
SKIP_PREFIXES: tuple[str, ...] = (
    "browser/chromium/src/",
    "browser/chromium/node_modules/",
    "browser/chromium/depot_tools/",
    "node_modules/",
    "packages/doe-gpu/node_modules/",
    "demos/gaussian-splat-viewer/data/",
    # The gate and its own doc are allowed to name the rule they enforce.
    "bench/gates/doe_private_strategy_leak_gate.py",
    "docs/licensing.md",
)


OUROBOROS_PATH = "cross-repo path reference to ouroboros/"
# Code that runs only in the owner's workspace, where that folder exists.
LOCAL_WORKSPACE_FILES = {"browser/chromium/extension-plugins/deco/helper.mjs"}


@dataclass(frozen=True)
class Rule:
    label: str
    word: bytes  # Lowercase; every match contains it. Finding it is faster than the pattern.
    pattern: re.Pattern[bytes]


# Patterns that indicate a leak into Doe's public surface.
RULES: list[Rule] = [
    Rule(
        OUROBOROS_PATH,
        b"ouroboros/",
        re.compile(rb"\bouroboros/"),
    ),
    Rule(
        "competitive framing token 'moat'",
        b"moat",
        re.compile(rb"\bmoat(?:s|ed|ing)?\b", re.IGNORECASE),
    ),
    Rule(
        "competitive framing phrase 'infrastructure dominance'",
        b"infrastructure",
        re.compile(rb"infrastructure[- ]dominance", re.IGNORECASE),
    ),
    Rule(
        "GTM framing 'go-to-market'",
        b"market",
        re.compile(rb"go[- ]to[- ]market", re.IGNORECASE),
    ),
    Rule(
        "outreach framing 'pilot outreach'",
        b"outreach",
        re.compile(rb"pilot[- ]outreach", re.IGNORECASE),
    ),
]


def tracked_files() -> list[str]:
    result = subprocess.run(
        ["git", "-C", str(REPO_ROOT), "ls-files", "-z"],
        capture_output=True,
        text=True,
        check=True,
    )
    return [name for name in result.stdout.split("\0") if name]


def is_skipped(path: str) -> bool:
    path = path.removesuffix(".doc.jsonl") + ".md" if path.endswith(".doc.jsonl") else path
    return any(path == p or path.startswith(p) for p in SKIP_PREFIXES)


def scan(path: str) -> list[tuple[str, int, str]]:
    full = REPO_ROOT / path
    if full.is_symlink() or full.is_dir():  # A link's target is scanned itself; a folder is a submodule.
        return []
    try:
        data = full.read_bytes()
    except OSError as error:
        return [("cannot read the file", 0, str(error.strerror))]
    if b"\0" in data:
        return []
    hits: list[tuple[str, int, str]] = []
    lowered = data.lower()
    for rule in RULES:
        if rule.word not in lowered:
            continue
        if rule.label == OUROBOROS_PATH and path in LOCAL_WORKSPACE_FILES:
            continue
        for match in rule.pattern.finditer(data):
            line_no = data.count(b"\n", 0, match.start()) + 1
            snippet = match.group(0).decode("utf-8", "replace")
            hits.append((rule.label, line_no, snippet))
    return hits


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--show-all",
        action="store_true",
        help="Print every violation. Default shows first 40 then counts.",
    )
    args = parser.parse_args()

    violations: list[tuple[str, str, int, str]] = []
    paths = [path for path in tracked_files() if not is_skipped(path)]
    if not paths:
        print("doe_private_strategy_leak_gate: FAIL: no tracked files to scan", file=sys.stderr)
        return 1
    for path in paths:
        for label, line_no, snippet in scan(path):
            violations.append((path, label, line_no, snippet))

    if not violations:
        print(f"doe_private_strategy_leak_gate: PASS ({len(paths)} files)")
        return 0

    print("doe_private_strategy_leak_gate: FAIL", file=sys.stderr)
    shown = violations if args.show_all else violations[:40]
    for path, label, line_no, snippet in shown:
        print(f"  {path}:{line_no}  {label}  ({snippet!r})", file=sys.stderr)
    if not args.show_all and len(violations) > len(shown):
        print(
            f"  ... and {len(violations) - len(shown)} more. Use --show-all.",
            file=sys.stderr,
        )
    print(f"\n{len(violations)} violation(s). Private strategy belongs in the Ouroboros repo.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
