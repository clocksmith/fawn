"""Resolve the packaged C provider that release and drop-in gates qualify.

Mirrors packages/doe-gpu/src/vendor/webgpu/platform-package.js: the C stage is
DOE_C_STAGE, else .cache/doe-c-packages/<HEAD> as written by
`make -C runtime/c package`; the provider and its compiler sit in the stage's
lib/ (bin/ on Windows). A library built by the retired Zig runtime is recognised
by name and never qualifies in place of the C package.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Mapping

REPO_ROOT = Path(__file__).resolve().parents[2]
STAGE_PARENT = Path(".cache/doe-c-packages")
UNRESOLVED_REVISION = "unresolved-HEAD"

C_LIBRARY_NAMES = {
    "linux": "libwebgpu_doe_c.so",
    "darwin": "libwebgpu_doe_c.dylib",
    "win32": "webgpu_doe_c.dll",
}
C_COMPILER_NAMES = {
    "linux": "libdoe_compiler.so",
    "darwin": "libdoe_compiler.dylib",
    "win32": "doe_compiler.dll",
}
# Exact artifact names, as libraryFlavor() in platform-package.js.
_ZIG_UNIX = re.compile(r"^libwebgpu_doe(?:_(?:full|compute))?\.(?:so|dylib)$")
_ZIG_WINDOWS = re.compile(r"^(?:lib)?webgpu_doe(?:_(?:full|compute))?\.dll$")
_C_UNIX = re.compile(r"^libwebgpu_doe_c\.(?:so|dylib)$")
_C_WINDOWS = re.compile(r"^(?:lib)?webgpu_doe_c\.dll$")


def host_platform(platform: str | None = None) -> str:
    """Map a sys.platform value to the package platform key."""
    value = platform or sys.platform
    if value.startswith("linux"):
        return "linux"
    if value in ("darwin", "win32"):
        return value
    raise ValueError(f"unsupported C package platform: {value}")


def library_flavor(path: str | os.PathLike[str]) -> str:
    """Classify a provider path by its exact file name."""
    name = re.split(r"[\\/]", str(path))[-1]
    if _C_UNIX.match(name) or _C_WINDOWS.match(name):
        return "doe-c"
    if _ZIG_UNIX.match(name) or _ZIG_WINDOWS.match(name):
        return "doe-dropin"
    return "unknown"


def provider_role_failure(artifact: str | os.PathLike[str]) -> str:
    """Admit only the packaged C provider."""
    flavor = library_flavor(artifact)
    if flavor == "doe-dropin":
        return (
            f"{artifact} is a Zig-built drop-in library, not a qualifying substitute. "
            "Qualify the packaged C provider (libwebgpu_doe_c)."
        )
    if flavor != "doe-c":
        return f"qualifying drop-in artifact must be the packaged C provider (libwebgpu_doe_c); got {artifact}"
    return ""


def c_stage_root(
    root: Path = REPO_ROOT, environ: Mapping[str, str] | None = None
) -> Path:
    """Return DOE_C_STAGE or the committed-revision stage; never search."""
    environment = os.environ if environ is None else environ
    if environment.get("DOE_C_STAGE"):
        return Path(environment["DOE_C_STAGE"]).resolve()
    result = subprocess.run(
        ["git", "rev-parse", "--verify", "HEAD"],
        cwd=root,
        capture_output=True,
        text=True,
        check=False,
        timeout=5,
    )
    revision = result.stdout.strip()
    if result.returncode != 0 or not re.fullmatch(r"[0-9a-f]{40}", revision):
        revision = UNRESOLVED_REVISION
    return root / STAGE_PARENT / revision


def _stage_member(
    names: Mapping[str, str],
    platform: str | None,
    root: Path,
    environ: Mapping[str, str] | None,
) -> Path:
    key = host_platform(platform)
    directory = "bin" if key == "win32" else "lib"
    return c_stage_root(root, environ) / directory / names[key]


def packaged_c_library(
    platform: str | None = None,
    root: Path = REPO_ROOT,
    environ: Mapping[str, str] | None = None,
) -> Path:
    return _stage_member(C_LIBRARY_NAMES, platform, root, environ)


def packaged_c_compiler(
    platform: str | None = None,
    root: Path = REPO_ROOT,
    environ: Mapping[str, str] | None = None,
) -> Path:
    return _stage_member(C_COMPILER_NAMES, platform, root, environ)


def display_path(path: Path, root: Path = REPO_ROOT) -> str:
    """Repository-relative text for CLI defaults; absolute outside the root."""
    try:
        return path.relative_to(root).as_posix()
    except ValueError:
        return str(path)


def default_c_library_arg(platform: str | None = None) -> str:
    return display_path(packaged_c_library(platform))


def default_c_compiler_arg(platform: str | None = None) -> str:
    return display_path(packaged_c_compiler(platform))
