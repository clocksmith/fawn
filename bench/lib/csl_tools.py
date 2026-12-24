"""Find the CSL command-line tools that nothing in this repository builds.

They were removed on 2026-12-23. docs/csl-quarantine.md names the last commit
that has them and says how to build them; DOE_CSL_TOOLS_DIR then names the
directory that holds them. Callers fail when a tool is absent, they never
substitute another one.
"""
from __future__ import annotations

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
TOOLS_DIR_ENV = "DOE_CSL_TOOLS_DIR"
HOST_PLAN_TOOL = "doe-csl-host-plan-tool"
SIM_RUNNER = "doe-csl-sim-runner"
BUNDLE_EMITTER = "doe-csl-bundle-emitter"


def find_csl_tool(name: str) -> Path | None:
    """The absolute path of a tool in DOE_CSL_TOOLS_DIR, or None when it is not there."""
    directory = os.environ.get(TOOLS_DIR_ENV, "").strip()
    if not directory:
        return None
    path = Path(directory).expanduser().resolve() / name
    return path if path.is_file() else None


def require_csl_tool(name: str, explicit: str | Path | None = None) -> Path:
    """An explicit path (relative ones start at the repository), or the tool in
    DOE_CSL_TOOLS_DIR. Raises FileNotFoundError when neither exists."""
    path = REPO_ROOT / explicit if explicit else find_csl_tool(name)
    if path is None or not path.is_file():
        raise FileNotFoundError(
            f"{name} not found{f' at {path}' if path else ''}. Its sources were removed on "
            f"2026-12-23; build it from history and set {TOOLS_DIR_ENV}, as "
            "docs/csl-quarantine.md describes."
        )
    return path
