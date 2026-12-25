"""bench/STYLE.md rules that Python's own parser can check.

`python_style_known.json` counts the older cases in each file. New ones fail, and so does a
count that no longer matches: lower or remove it when a file is cleaned up, and rename the entry when a file is renamed.
Only tracked files are read, so stage a new file before running this.

Run by hand: `python3 -m unittest bench.tests.test_python_style_rules`.
"""

from __future__ import annotations

import ast
import json
import re
import subprocess
import unittest
from collections.abc import Callable
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
KNOWN = json.loads(Path(__file__).with_name("python_style_known.json").read_text(encoding="utf-8"))


def unannotated(tree: ast.AST) -> int:
    """Functions with an unannotated parameter (self and cls aside) or no return type."""
    count = 0
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        spec = node.args
        parameters = [*spec.posonlyargs, *spec.args, *spec.kwonlyargs, *filter(None, (spec.vararg, spec.kwarg))]
        missing = [p for p in parameters if p.annotation is None and p.arg not in ("self", "cls")]
        count += bool(missing or node.returns is None)
    return count


def relative_imports(tree: ast.AST) -> int:
    return sum(isinstance(node, ast.ImportFrom) and node.level > 0 for node in ast.walk(tree))


def marker_comments(source: str) -> int:
    """Comments that open with TODO or FIXME."""
    return len(re.findall(r"#\s*(?:TODO|FIXME)\b", source))


def python_sources(*folders: str) -> dict[str, str]:
    names = subprocess.run(
        ["git", "ls-files", "-z", "--", *folders], cwd=REPO_ROOT, capture_output=True, text=True, check=True
    ).stdout.split("\0")
    files = [name for name in names if name and (REPO_ROOT / name).is_file()]
    if len(files) < 100:
        raise AssertionError(f"only {len(files)} files found")
    return {name: (REPO_ROOT / name).read_text(encoding="utf-8") for name in files}


def count_by_file(rule: Callable[[ast.AST], int]) -> dict[str, int]:
    counts = {name: rule(ast.parse(source)) for name, source in python_sources("bench/*.py").items()}
    return {name: count for name, count in counts.items() if count}


class PythonStyleRules(unittest.TestCase):
    maxDiff = None

    def test_the_rules_find_a_violation(self) -> None:
        self.assertEqual(unannotated(ast.parse("def f(a, b: int) -> None: ...\ndef g() -> int: ...\ndef h(): ...")), 2)
        self.assertEqual(relative_imports(ast.parse("from . import a\nfrom bench import b")), 1)
        for word in ("TODO", "FIXME"):
            self.assertEqual(marker_comments(f"x = 1  # {word}: later\n# a {word.lower()} list\n"), 1)

    def test_functions_are_annotated(self) -> None:
        self.assertEqual(count_by_file(unannotated), KNOWN["unannotatedFunctions"])

    def test_no_comment_is_a_todo(self) -> None:
        sources = python_sources("bench/*.py", "pipeline/*.py", "scripts/*.py")
        found = [name for name, source in sources.items() if marker_comments(source)]
        self.assertEqual(found, [], "finish it, or put the open blocker on its page under docs/status/")

    def test_imports_are_absolute(self) -> None:
        self.assertEqual(count_by_file(relative_imports), KNOWN["relativeImports"])


if __name__ == "__main__":
    unittest.main()
