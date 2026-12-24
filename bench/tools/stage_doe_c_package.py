#!/usr/bin/env python3
"""Build the C package of HEAD into the stage that this repository reads.

The stage is the one bench/lib/doe_c_package.py resolves. A finished stage is
kept: it belongs to one commit, so it cannot go stale. Extra arguments go to
runtime/c/tools/build-native-package.py, for example --cc or --dxc-root.
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from bench.lib.doe_c_package import c_stage_root  # noqa: E402

PACKAGE_BUILDER = REPO_ROOT / "runtime/c/tools/build-native-package.py"


def build_command(stage: Path, build: Path, extra: list[str]) -> list[str]:
    return [
        sys.executable,
        str(PACKAGE_BUILDER),
        "--ref",
        "HEAD",
        "--build",
        str(build),
        "--destination",
        str(stage),
        *extra,
    ]


def main(argv: list[str]) -> int:
    stage = c_stage_root()
    if (stage / "MANIFEST.json").is_file():
        print(f"kept {stage}")
        return 0
    with tempfile.TemporaryDirectory(prefix="doe-c-package-") as temporary:
        # The builder refuses an existing build directory.
        command = build_command(stage, Path(temporary) / "build", argv)
        return subprocess.run(command, cwd=REPO_ROOT, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
