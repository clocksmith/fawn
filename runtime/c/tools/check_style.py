#!/usr/bin/env python3
"""Enforce the mechanically checkable rules of runtime/c/STYLE.md.

Each failure names its rule:
  size     C, C++ and Objective-C sources/headers have at most 999 physical lines.
  license  The first three lines carry an SPDX-License-Identifier.
  guard    Headers have an #ifndef/#define include guard or #pragma once.
  pragma   No compiler diagnostic suppression, by #pragma or _Pragma.
  flags    Owner Makefiles that define CFLAGS compile strict C11 with -Werror
           and -Wconversion (narrowing and signedness), and no CFLAGS, CXXFLAGS or CPPFLAGS line turns a warning off.
  test     Every test source (tests/*.c, *.cpp, *.m) is named by a Makefile, .mk,
           .py or .cmd build script of its own owner, or by path (owner/tests/x.c)
           by another one, so no client exists only as manual instructions and
           silently stops compiling. A sealed test must run too.
  tmp      Makefile/.mk defaults never name a fixed /tmp path: default scratch
           trees live under $(DOE_C_TMP) from build-root.mk, one per checkout,
           so clones on one host never mix each other's objects.
  adapter  Native public consumers select adapters only through
           tests/adapter_class.h (no direct forceFallbackAdapter or CPU-type checks);
           tests/backend_selection.c tests fallback semantics themselves.
  status   A switch on a value named status or *_status has no default label, so
           -Werror=switch names it when the enum gains a value. Return the
           fallback for an out-of-range value after the switch.
  dropped  Outside tests, a call to a function that returns a *status, *_result or
           *_failure type uses the value, or says (void) where only the first
           error matters.

Frozen evidence is exempt from license and guard, never from size: files under
an independent_tests* directory, and files whose exact bytes still match a
digest in a committed runtime/c *.sha256 seal. A sealed file that has changed
is live source again and must comply. Judgment rules (ownership, failure
publication, lifetimes) stay in STYLE.md and review; this is not a quality score.
"""
from __future__ import annotations

import hashlib
from pathlib import Path
import re
import subprocess
import sys

from check_source_size import MAX_LINES, check as check_size

ROOT = Path(__file__).resolve().parents[3]
SOURCE_SUFFIXES = {".c", ".h", ".cpp", ".hpp", ".m", ".mm"}
HEADER_SUFFIXES = {".h", ".hpp"}
STRICT_FLAGS = ("-std=c11", "-Wall", "-Wextra", "-Wpedantic", "-Wconversion", "-Werror")
SEAL_LINE = re.compile(r"([0-9a-f]{64})\s+\*?(\S.*)")
GUARD = re.compile(rb"^\s*#\s*ifndef\s+(\w+)\s*\n\s*#\s*define\s+\1\b", re.MULTILINE)
PRAGMA_ONCE = re.compile(rb"^\s*#\s*pragma\s+once\b", re.MULTILINE)
SUPPRESSION = re.compile(rb'(?:#\s*pragma\s+|\b_Pragma\s*\(\s*")(?:(?:GCC|clang)\s+diagnostic\s+(?:ignored|warning)|warning\s*\()')
WARNING_OFF = re.compile(r"^\s*(?:C|CXX|CPP)FLAGS\s*[:+?]?=.*?(\s-Wno-(?!error=)[\w-]+|\s-w\b)", re.MULTILINE)
CFLAGS = re.compile(r"^\s*CFLAGS\s*[:+?]?=", re.MULTILINE)
# Owner-scoped source patterns: (path prefix, pattern, exempt paths, rule, message).
SCOPED = (
    ("runtime/c/native/tests/", re.compile(rb"forceFallbackAdapter\s*=|WGPUAdapterType_CPU"),
     {"runtime/c/native/tests/adapter_class.h", "runtime/c/native/tests/backend_selection.c"},
     "adapter", "select adapters through tests/adapter_class.h"),
)

STATUS_SWITCH = re.compile(r"\bswitch\s*\(\s*(?:\w+(?:->|\.))*(?:\w+_)?status\s*\)\s*\{")
COMMENT_OR_LITERAL = re.compile(r'/\*.*?\*/|//[^\n]*|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'', re.DOTALL)
# DoeDropinStatus is a uint32_t in the public ABI, so the compiler cannot check its cases.
INTEGER_STATUS = {"runtime/c/dropin-policy/src/policy.c"}


def status_default_lines(source: str) -> list[int]:
    """Lines of status switches whose own body, not a nested one, has a default label."""
    code = COMMENT_OR_LITERAL.sub(lambda match: re.sub(r"[^\n]", " ", match.group()), source)
    lines = []
    for match in STATUS_SWITCH.finditer(code):
        depth = 1
        for token in re.finditer(r"[{}]|\bdefault\s*:", code[match.end():]):
            depth += {"{": 1, "}": -1}.get(token.group(), 0)
            if depth == 0:
                break
            if depth == 1 and token.group().startswith("default"):
                lines.append(code.count("\n", 0, match.start()) + 1)
                break
    return lines


RETURNS_STATUS = re.compile(r"^(static\s+)?(?:inline\s+)?(?:extern\s+)?(?:[A-Z_]+\s+)?(?:(?:const|enum|struct)\s+)*"
                            r"\w*(?:[Ss]tatus|_result|_failure)\s+(\w+)\s*\(", re.MULTILINE)
CALL_STATEMENT = re.compile(r"(?:[;{})]|\b(?:else|do)\b|\bcase\b[^:;?{}]*:|\bdefault\s*:"
                            r"|(?<=[;{}])\s*[A-Za-z_]\w*\s*:)\s*(\w+)\s*\(")
STATIC_NAME = re.compile(r"^static\s[^;={}()]*?\b(\w+)\s*\(", re.MULTILINE)
DIRECTIVE = re.compile(r"^[ \t]*#(?![ \t]*define\b)(?:[^\n]*\\\n)*[^\n]*", re.MULTILINE)
NOT_PRODUCT = re.compile(r"/(tests?|integration|independent_tests\w*|review|evidence|reference)/")


def dropped_statuses(sources: dict[str, str]) -> list[str]:
    """Calls whose status nobody looks at. A static function counts in its own file only."""
    def blank(match: re.Match[str]) -> str:
        return re.sub(r"[^\n]", " ", match.group())
    code = {path: DIRECTIVE.sub(blank, COMMENT_OR_LITERAL.sub(blank, text)) for path, text in sources.items()}
    shared: set[str] = set()
    local: dict[str, set[str]] = {path: set() for path in code}
    for path, text in code.items():
        for static, name in RETURNS_STATUS.findall(text):
            (local[path] if static and not path.endswith(".h") else shared).add(name)
    failures = []
    for path, text in code.items():
        # A static function hides a shared one of the same name in its own file.
        checked = (shared - set(STATIC_NAME.findall(text))) | local[path]
        for match in CALL_STATEMENT.finditer(text):
            name = match[1]
            if name not in checked:
                continue
            if text[:match.start(1)].rstrip()[-20:].replace(" ", "").endswith("(void)"):
                continue
            end, depth = match.end(), 1
            while end < len(text) and depth:
                depth += {"(": 1, ")": -1}.get(text[end], 0)
                end += 1
            if text[end:].lstrip().startswith(";"):
                failures.append(f"dropped: {path}:{text.count(chr(10), 0, match.start(1)) + 1}: "
                                f"the status of {name} is not looked at")
    return failures


def tracked(root: Path) -> list[str]:
    declared = root.resolve()
    toplevel = Path(subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"], cwd=root, text=True,
        stderr=subprocess.PIPE).strip()).resolve()
    if toplevel != declared:
        raise ValueError(f"Git toplevel {toplevel} does not match source root {declared}")
    output = subprocess.check_output(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z",
         "--", "runtime/c"], cwd=root)
    paths = sorted({p.decode() for p in output.split(b"\0") if p})
    if not any(Path(path).suffix in SOURCE_SUFFIXES for path in paths):
        raise ValueError("empty C source inventory; no style acceptance established")
    return paths


def sealed_files(root: Path, paths: list[str]) -> set[str]:
    """Paths whose current bytes equal a digest recorded by a committed seal."""
    sealed: set[str] = set()
    for seal in (p for p in paths if p.endswith(".sha256")):
        seal_path = root / seal
        if not seal_path.is_file():
            continue
        for line in seal_path.read_text(errors="replace").splitlines():
            match = SEAL_LINE.match(line.strip())
            if not match:
                continue
            digest, name = match.groups()
            for candidate in (Path(name), Path(seal).parent / name):
                full = root / candidate
                if full.is_file() and not full.is_symlink():
                    if hashlib.sha256(full.read_bytes()).hexdigest() == digest:
                        sealed.add(candidate.as_posix())
                    break
    return sealed


def frozen(path: str, sealed: set[str]) -> bool:
    return any(part.startswith("independent_tests") for part in Path(path).parts) or path in sealed


def source_failures(root: Path, path: str, is_frozen: bool) -> list[str]:
    full = root / path
    if (error := check_size(full)) is not None:
        return [f"size: {error}"]
    data = full.read_bytes()
    failures = []
    if SUPPRESSION.search(data):
        failures.append(f"pragma: {path}: diagnostic suppression; fix the warning instead")
    for prefix, pattern, exempt, rule, message in SCOPED:
        if path.startswith(prefix) and path not in exempt and pattern.search(data):
            failures.append(f"{rule}: {path}: {message}")
    if is_frozen:
        return failures
    if path not in INTEGER_STATUS:
        failures += [f"status: {path}:{line}: list every status instead of using default"
                     for line in status_default_lines(data.decode("utf-8", "replace"))]
    if b"SPDX-License-Identifier:" not in b"\n".join(data.splitlines()[:3]):
        failures.append(f"license: {path}: no SPDX-License-Identifier in the first three lines")
    if Path(path).suffix in HEADER_SUFFIXES and not (GUARD.search(data) or PRAGMA_ONCE.search(data)):
        failures.append(f"guard: {path}: header has no include guard")
    return failures


FIXED_TMP_DEFAULT = re.compile(r"^\s*(\w+)\s*[:+?]*=\s*/tmp/", re.MULTILINE)


def makefile_failures(root: Path, path: str) -> list[str]:
    text = (root / path).read_text()
    failures = [] if path == "runtime/c/build-root.mk" else [  # The root itself.
        f"tmp: {path}: {name} defaults to a fixed /tmp path; use $(DOE_C_TMP)"
        for name in FIXED_TMP_DEFAULT.findall(text)]
    failures += [f"flags: {path}:{flag} turns a warning off; fix the warning instead"
                 for flag in WARNING_OFF.findall(text)]
    if not CFLAGS.search(text):
        return failures
    missing = [flag for flag in STRICT_FLAGS if flag not in text]
    return failures + ([f"flags: {path}: CFLAGS owner lacks {' '.join(missing)}"] if missing else [])


BUILD_SCRIPT_SUFFIXES = {".mk", ".py", ".cmd"}
TEST_SOURCE = re.compile(r"(^|/)tests/[^/]+\.(c|cpp|m)$")
# Milestone 11's own tests. Milestone 12's record pins their bytes, and they no
# longer match the compiler they were written for.
SUPERSEDED_TESTS = {"runtime/c/compiler/tests/test_m11_api.c", "runtime/c/compiler/tests/test_m11_private.c"}


def orphan_tests(root: Path, paths: list[str]) -> list[str]:
    scripts = [p for p in paths if Path(p).name == "Makefile" or Path(p).suffix in BUILD_SCRIPT_SUFFIXES]
    texts = {p: (root / p).read_text(errors="replace") for p in scripts if (root / p).is_file()}
    failures = []
    for path in paths:
        if not TEST_SOURCE.search(path) or frozen(path, SUPERSEDED_TESTS):
            continue
        owner = Path(path).parents[1]
        by_path = f"{owner.name}/tests/{Path(path).name}"
        if not any(by_path in text or (Path(script).is_relative_to(owner) and Path(path).name in text)
                   for script, text in texts.items()):
            failures.append(f"test: {path}: no Makefile or build script of its owner names it")
    return failures


def run(root: Path, paths: list[str]) -> tuple[int, list[str]]:
    sealed = sealed_files(root, paths)
    sources = [p for p in paths if Path(p).suffix in SOURCE_SUFFIXES]
    failures = []
    for path in sources:
        failures.extend(source_failures(root, path, frozen(path, sealed)))
    failures.extend(orphan_tests(root, paths))
    failures.extend(dropped_statuses({path: (root / path).read_text(errors="replace")
                                      for path in sources if not NOT_PRODUCT.search("/" + path)}))
    for path in (p for p in paths if Path(p).name == "Makefile" or Path(p).suffix == ".mk"):
        failures.extend(makefile_failures(root, path))
    return len(sources), failures


def main() -> int:
    try:
        paths = tracked(ROOT)
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        print(f"inventory: {error}", file=sys.stderr)
        return 1
    count, failures = run(ROOT, paths)
    for failure in failures:
        print(failure, file=sys.stderr)
    print(f"C style check: {count} sources, {len(failures)} failures; line limit {MAX_LINES}")
    return bool(failures)


if __name__ == "__main__":
    raise SystemExit(main())
