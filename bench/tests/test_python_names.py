"""Every name that Python code uses must exist.

Python finds a missing name only when the line runs, so a moved helper can break a tool that no
test starts. These checks read the source and run nothing. Only tracked files are read.

Run by hand: `python3 -m unittest bench.tests.test_python_names`.
"""

from __future__ import annotations

import ast
import builtins
import re
import subprocess
import symtable
import sys
import unittest
from collections import Counter
from collections.abc import Iterator
from functools import cache
from pathlib import Path

from bench.tests.test_python_style_rules import REPO_ROOT, python_sources

FOLDERS = ("bench/*.py", "browser/*.py", "pipeline/*.py", "runtime/*.py", "scripts/*.py")
STAR_IMPORT = re.compile(r"^\s*from \S+ import \*", re.MULTILINE)
MODULE_NAMES = {*dir(builtins), "__file__", "__path__"}
# Packages from outside the repository. A new one is added here; any other unknown module is a mistake.
OUTSIDE_PACKAGES = {
    *("PIL", "cerebras", "gguf", "jsonschema", "numpy", "onnx", "onnxruntime", "onnxruntime_ep_webgpu", "playwright"),
    *("pytest", "referencing", "scipy", "sklearn", "tokenizers", "torch", "transformers"),
    "source_architecture",  # Used by one dated record under bench/out; it is gone and the record stays as it was.
}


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


def find_module(dotted: str, folder: Path, root: Path = REPO_ROOT) -> Path | None:
    """The file or folder of a repository module; scripts also import from bench/ and their own folder."""
    targets = [base.joinpath(*dotted.split(".")) for base in (folder, root, root / "bench")]
    files = (target.with_suffix(".py") for target in targets)
    return next((file for file in files if file.is_file()), None) or next((t for t in targets if t.is_dir()), None)


@cache
def tracked_modules() -> set[str]:
    """The name of every tracked Python file: tools also import from folders that they put on the path themselves."""
    names = subprocess.run(["git", "ls-files", "*.py"], cwd=REPO_ROOT, capture_output=True, text=True, check=True)
    return {Path(name).stem for name in names.stdout.splitlines()}


def is_missing(dotted: str, folder: Path, root: Path) -> bool:
    """Whether nothing explains a module: no file here, not the standard library, and no known outside package."""
    if find_module(dotted, folder, root) is not None:
        return False
    package = dotted.split(".")[0]
    if find_module(package, folder, root) is not None:
        return True
    return package not in sys.stdlib_module_names | OUTSIDE_PACKAGES | tracked_modules()


def has_name(module: Path, name: str) -> bool:
    """Whether a module file, or a package folder, offers the name."""
    if module.is_dir():
        if (module / f"{name}.py").is_file() or (module / name).is_dir():
            return True
        module = module / "__init__.py"
        if not module.is_file():
            return False
    defined = names_in(module)
    return defined is None or name in defined


def missing_imports(tree: ast.AST, folder: Path, root: Path = REPO_ROOT) -> list[str]:
    """Repository modules that do not exist, and names taken from one that does not define them."""
    missing = []
    modules: dict[str, Path | None] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            missing += [a.name for a in node.names if is_missing(a.name, folder, root)]
            modules.update({a.asname: find_module(a.name, folder, root) for a in node.names if a.asname})
        if not isinstance(node, ast.ImportFrom) or node.level or not node.module:
            continue
        target = find_module(node.module, folder, root)
        if target is None:
            if is_missing(node.module, folder, root):
                missing.append(node.module)
            continue
        for alias in node.names:
            if alias.name != "*" and not has_name(target, alias.name):
                missing.append(f"{node.module}.{alias.name}")
            elif target.is_dir():
                modules[alias.asname or alias.name] = find_module(f"{node.module}.{alias.name}", folder, root)
    stored = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name) and not isinstance(node.ctx, ast.Load)}
    stored |= {node.arg for node in ast.walk(tree) if isinstance(node, ast.arg)}
    for node in ast.walk(tree):
        if not isinstance(node, ast.Attribute) or not isinstance(node.value, ast.Name) or node.value.id in stored:
            continue
        module = modules.get(node.value.id)
        if isinstance(node.ctx, ast.Load) and module and not node.attr.startswith("__") and not has_name(module, node.attr):
            missing.append(f"{node.value.id}.{node.attr}")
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
        for source, missing in (
            ("from native_compare_modules.runner import command_for, not_there", "native_compare_modules.runner.not_there"),
            ("from bench.lib import not_there", "bench.lib.not_there"),
            ("from bench.lib.not_there import x", "bench.lib.not_there"),
            ("import bench.lib.not_there", "bench.lib.not_there"),
            ("import bench.lib.not_there as m\nm.x()", "bench.lib.not_there"),
            ("import not_there", "not_there"),
            ("from not_there import x", "not_there"),
            ("from native_compare_modules import runner as r\nr.command_for(r.not_there)", "r.not_there"),
        ):
            self.assertEqual(missing_imports(ast.parse(source), REPO_ROOT), [missing])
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
