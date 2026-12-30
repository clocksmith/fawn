#!/usr/bin/env python3
"""Enforce the mechanically checkable rules of runtime/c/STYLE.md.

Each failure names its rule:
  size     C, C++ and Objective-C sources/headers have at most 999 physical lines.
  license  The first three lines carry an SPDX-License-Identifier.
  guard    Headers have an #ifndef/#define include guard or #pragma once.
  pragma   No compiler diagnostic suppression, by #pragma or _Pragma.
  condition  Classify conditional macros and cap repeated guards per file.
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

from collections import Counter
import hashlib
from pathlib import Path
import re
import subprocess
import sys

from check_source_size import MAX_LINES, check as check_size

ROOT = Path(__file__).resolve().parents[3]
ADAPTER_ROOTS = ("runtime/bridge/", "runtime/js/", "browser/")
VENDORED = ("runtime/bridge/onnxruntime-ep/vendor/",)
HEADER_SUFFIXES = {".h", ".hpp", ".hh", ".hxx"}
SOURCE_SUFFIXES = HEADER_SUFFIXES | {".c", ".cc", ".cpp", ".cxx", ".m", ".mm", ".inc"}
STRICT_FLAGS = ("-std=c11", "-Wall", "-Wextra", "-Wpedantic", "-Wconversion", "-Werror")
SEAL_LINE = re.compile(r"([0-9a-f]{64})\s+\*?(\S.*)")
GUARD = re.compile(rb"^\s*#\s*ifndef\s+(\w+)\s*\n\s*#\s*define\s+\1\b", re.MULTILINE)
PRAGMA_ONCE = re.compile(rb"^\s*#\s*pragma\s+once\b", re.MULTILINE)
SUPPRESSION = re.compile(rb'(?:#\s*pragma\s+|\b_Pragma\s*\(\s*"|\b__pragma\s*\(\s*)(?:(?:GCC|clang)\s+diagnostic\s+(?:ignored|warning)|warning\s*\()')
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


# Only the files in the named vendor roots are foreign. An authored adapter
# cannot opt out by putting "vendor" or "independent_tests" in its name.
def adapter_source(path: str) -> bool:
    return path.startswith(ADAPTER_ROOTS) and not path.startswith(VENDORED)


PLATFORM = frozenset("""
    _WIN32 _WIN64 _WIN32_WINNT WIN32_LEAN_AND_MEAN NOMINMAX COBJMACROS _MSC_VER
    __APPLE__ __MACH__ __linux__ __GLIBC__ _GNU_SOURCE _DEFAULT_SOURCE _DARWIN_C_SOURCE
    __ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ _POSIX_C_SOURCE _SC_NPROCESSORS_ONLN
    _M_IX86 _M_X64 __i386__ __x86_64__ __arm64__ __aarch64__ __wasm__ DOE_SHA256_X86
    __GNUC__ __clang__ __cplusplus __BLOCKS__ __FAST_MATH__ __FINITE_MATH_ONLY__
    UINT32_MAX UINT64_MAX SIZE_MAX UINTPTR_MAX VK_KHR_maintenance5
    DOE_DX_REQUIRE_WINDOWS DOE_HOST_RELATIVE_CONDITION DOE_SURFACE_XLIB
""".split())
INSTRUMENTATION = frozenset("""
    __SANITIZE_ADDRESS__ __has_feature address_sanitizer NATIVE_IMAGE_ASAN NDEBUG EXTENDED_ENV
    DOE_ADAPTER_REQUEST_API_CONTROL DOE_ADAPTER_REQUEST_UNIT_ONLY DOE_CACHE_IDENTITY_VARIANT
    DOE_CACHE_TEST_WRAP DOE_FUTURES_TESTING DOE_FUTURES_TEST_INSTANCE_LIMIT DOE_FUTURES_TEST_DARWIN
    DOE_FUTURES_TEST_LEGACY_LIMIT DOE_FUTURES_TEST_SEQUENCE_LIMIT DOE_LABELS_TESTING
    DOE_LABELS_TEST_CAPACITY_LIMIT DOE_INSTANCE_TESTING DOE_INSTANCE_TEST_REFERENCE_LIMIT
    DOE_PLATFORM_TEST_DARWIN_RELATIVE DOE_NATIVE_VK_PROFILE_ADD DOE_NATIVE_VK_PROFILE_CLEAR
    DOE_PASS_TIMESTAMP_ALLOC_WRAP DOE_PREPARED_COUNT_ANALYSES DOE_SHA_TEST_PLATFORM_FAILURE
    DOE_TEST_BASELINE DOE_TEST_DISK_WRAPPERS DOE_TEST_SIGNAL_FAULT DOE_VK_TEST_PROFILE_AMD
    DOE_VK_TEST_PROFILE_CANDIDATE FAWN_TEST_CHECKPOINT_TRANSPORT JOB_WRAP_ALLOCATORS WRAP_ALLOCATORS
""".split())
BUILD = frozenset("""
    DOE_COMPUTE_PROGRAM_CONTRACT DOE_HOST_FILE_OUTPUT DOE_NAPI_EXPLICIT_HOST_HOOK
    DOE_RUNTIME_DAWN DOE_RUNTIME_BACKEND_ID DOE_RUNTIME_MODULE DOE_JSON_IMPLEMENTATION
    DOE_WORKERS_IMPLEMENTATION FAWN_IN_DAWN_WIRE
""".split())
CONDITIONAL = re.compile(r"^[ \t]*#[ \t]*(?:if|elif)(?:n?def)?\b(.*)$", re.MULTILINE)
MAX_GUARDS = 8


def condition_failures(path: str, data: bytes) -> list[str]:
    """Count each symbol once per logical directive, regardless of spelling or polarity."""
    source = data.decode("utf-8", "replace").replace("\r\n", "\n")
    source = re.sub(r"\\\n", "", source)
    code = COMMENT_OR_LITERAL.sub(lambda m: re.sub(r"[^\n]", " ", m[0]), source)
    guard = re.match(GUARD.pattern.decode(), code) if Path(path).suffix in HEADER_SUFFIXES else None
    counts: Counter[str] = Counter()
    failures = []
    for directive in CONDITIONAL.finditer(code):
        if guard and guard.start() <= directive.start() < guard.end():
            continue
        names = set(re.findall(r"\b[A-Za-z_]\w*", directive[1])) - {"defined"}
        unknown = names - PLATFORM - INSTRUMENTATION - BUILD
        if unknown or not names:
            labels = ", ".join(sorted(unknown)) or directive[1].strip()
            failures.append(f"condition: {path}: unclassified condition {labels}")
        counts.update(names)
    for name, count in sorted(counts.items()):
        if count > MAX_GUARDS:
            failures.append(f"condition: {path}: {count} guards on {name}, limit {MAX_GUARDS}; group platform code")
    return failures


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
         "--", "runtime/c", *ADAPTER_ROOTS], cwd=root)
    paths = sorted({p.decode() for p in output.split(b"\0") if p})
    paths = [p for p in paths if p.startswith("runtime/c/") or adapter_source(p)]
    if not any(path.startswith("runtime/c/") and Path(path).suffix in SOURCE_SUFFIXES for path in paths):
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
    if path.startswith("runtime/c/") or adapter_source(path):
        failures.extend(condition_failures(path, data))
    if not adapter_source(path) and path not in INTEGER_STATUS:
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
    core = [p for p in paths if not p.startswith(ADAPTER_ROOTS)]
    sealed = sealed_files(root, core)
    sources = [p for p in paths if Path(p).suffix in SOURCE_SUFFIXES and not p.startswith(VENDORED)]
    failures = []
    for path in sources:
        failures.extend(source_failures(root, path, not adapter_source(path) and frozen(path, sealed)))
    failures.extend(orphan_tests(root, core))
    failures.extend(dropped_statuses({path: (root / path).read_text(errors="replace")
                                      for path in sources if not adapter_source(path) and not NOT_PRODUCT.search("/" + path)}))
    for path in (p for p in core if Path(p).name == "Makefile" or Path(p).suffix == ".mk"):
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
