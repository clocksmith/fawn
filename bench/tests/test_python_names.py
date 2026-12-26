"""Every name that Python code uses must exist.

Python finds a missing name only when the line runs, so a moved helper can break a tool that no
test starts. These checks read the source and run nothing. Only tracked files are read.

Run by hand: `python3 -m unittest bench.tests.test_python_names`.
"""

from __future__ import annotations

import ast
import builtins
import re
import symtable
import unittest
from collections import Counter
from collections.abc import Iterator
from functools import cache
from pathlib import Path

from bench.tests.test_python_style_rules import REPO_ROOT, python_sources

FOLDERS = ("bench/*.py", "browser/*.py", "pipeline/*.py", "runtime/*.py", "scripts/*.py")
STAR_IMPORT = re.compile(r"^\s*from \S+ import \*", re.MULTILINE)
MODULE_NAMES = {*dir(builtins), "__file__", "__path__"}


def scopes(table: symtable.SymbolTable) -> Iterator[symtable.SymbolTable]:
    yield table
    for child in table.get_children():
        yield from scopes(child)


def defined_names(top: symtable.SymbolTable) -> set[str]:
    names = {s.get_name() for s in top.get_symbols() if s.is_assigned() or s.is_imported() or s.is_namespace()}
    for table in scopes(top):
        names.update(s.get_name() for s in table.get_symbols() if s.is_declared_global() and s.is_assigned())
    return names


def undefined_names(source: str) -> set[str]:
    if STAR_IMPORT.search(source):
        return set()
    top = symtable.symtable(source, "module", "exec")
    used = {
        symbol.get_name()
        for table in scopes(top)
        for symbol in table.get_symbols()
        if symbol.is_referenced() and (table is top or symbol.is_global())
    }
    return used - defined_names(top) - MODULE_NAMES


@cache
def names_in(path: Path) -> set[str] | None:
    """The names a module defines, or None when a star import hides them."""
    source = path.read_text(encoding="utf-8")
    return None if STAR_IMPORT.search(source) else defined_names(symtable.symtable(source, str(path), "exec"))


def missing_imports(tree: ast.AST, folder: Path, root: Path = REPO_ROOT) -> list[str]:
    """Names taken from a repository module that does not define them."""
    missing = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.ImportFrom) or node.level or not node.module:
            continue
        relative = Path(*node.module.split("."))
        target = next((base / relative for base in (root, folder) if (base / relative).with_suffix(".py").is_file()), None)
        if target is None:
            continue
        defined = names_in(target.with_suffix(".py"))
        if defined is not None:
            missing += [f"{node.module}.{a.name}" for a in node.names if a.name != "*" and a.name not in defined]
    return missing


def repeated_keys(tree: ast.AST) -> list[object]:
    """Constant keys that one dictionary literal gives twice; only the last one counts."""
    repeated = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            keys = Counter(key.value for key in node.keys if isinstance(key, ast.Constant))
            repeated += [key for key, count in keys.items() if count > 1]
    return repeated


class PythonNames(unittest.TestCase):
    maxDiff = None

    def test_the_checks_find_a_violation(self) -> None:
        self.assertEqual(undefined_names("import os\ndef f(a: int) -> int:\n    b = a\n    return b + c\n"), {"c"})
        self.assertEqual(undefined_names("def f() -> None:\n    global g\n    g = 1\nprint(g, __file__, len)\n"), set())
        tree = ast.parse("from bench.lib.hash_utils import file_sha256, not_there")
        self.assertEqual(missing_imports(tree, REPO_ROOT), ["bench.lib.hash_utils.not_there"])
        self.assertEqual(repeated_keys(ast.parse("{'a': 1, 'b': 2, 'a': 1}")), ["a"])

    def test_every_name_exists_and_no_dictionary_repeats_a_key(self) -> None:
        found = {}
        for name, source in python_sources(*FOLDERS).items():
            tree = ast.parse(source)
            problems = [
                *(f"undefined: {missing}" for missing in sorted(undefined_names(source))),
                *(f"not in its module: {missing}" for missing in missing_imports(tree, (REPO_ROOT / name).parent)),
                *(f"repeated key: {key!r}" for key in repeated_keys(tree)),
            ]
            if problems:
                found[name] = problems
        self.assertEqual(found, {})


if __name__ == "__main__":
    unittest.main()
