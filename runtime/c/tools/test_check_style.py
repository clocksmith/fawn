#!/usr/bin/env python3
"""Boundary tests for the mechanical C style rules, including frozen exemptions."""
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from check_style import run

SPDX = b"/* SPDX-License-Identifier: MIT */\n"
GUARDED = SPDX + b"#ifndef UNIT_H\n#define UNIT_H\nint unit;\n#endif\n"


class StyleTests(unittest.TestCase):
    def copy_checker(self, root: Path) -> Path:
        tools = root / "runtime/c/tools"
        tools.mkdir(parents=True)
        for name in ("check_style.py", "check_source_size.py"):
            shutil.copy2(Path(__file__).with_name(name), tools / name)
        return tools / "check_style.py"

    def test_cli_rejects_snapshot_inside_ignored_parent_repository(self):
        with tempfile.TemporaryDirectory() as directory:
            parent = Path(directory).resolve()
            subprocess.run(["git", "init", "-q", str(parent)], check=True)
            (parent / ".gitignore").write_text("ignored/\n")
            root = parent / "ignored/snapshot"
            script = self.copy_checker(root)
            (root / "runtime/c/unit.c").write_bytes(SPDX + b"int unit;\n")
            result = subprocess.run([sys.executable, str(script)], cwd=root,
                                    capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("does not match source root", result.stderr)
            self.assertNotIn("0 sources, 0 failures", result.stdout)

    def test_cli_rejects_empty_c_inventory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            script = self.copy_checker(root)
            result = subprocess.run([sys.executable, str(script)], cwd=root,
                                    capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("empty C source inventory", result.stderr)

    def test_cli_accepts_actual_source_root_and_nonempty_inventory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            script = self.copy_checker(root)
            (root / "runtime/c/unit.c").write_bytes(SPDX + b"int unit;\n")
            result = subprocess.run([sys.executable, str(script)], cwd=root,
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("1 sources, 0 failures", result.stdout)

    def check(self, files: dict[str, bytes]) -> list[str]:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, data in files.items():
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            return run(root, sorted(files))[1]

    def rules(self, files: dict[str, bytes]) -> list[str]:
        return [failure.split(":", 1)[0] for failure in self.check(files)]

    def test_compliant_sources_pass(self):
        self.assertEqual(self.rules({"o/a.c": SPDX + b"int a;\n", "o/a.h": GUARDED,
                                     "o/b.hpp": SPDX + b"#pragma once\n"}), [])

    def test_license_must_be_in_first_three_lines(self):
        self.assertEqual(self.rules({"o/a.c": b"\n\n\n" + SPDX}), ["license"])
        self.assertEqual(self.rules({"o/a.m": b"\n\n" + SPDX}), [])

    def test_header_guard_must_define_the_tested_name(self):
        wrong = SPDX + b"#ifndef UNIT_H\n#define OTHER_H\n#endif\n"
        self.assertEqual(self.rules({"o/a.h": wrong}), ["guard"])
        self.assertEqual(self.rules({"o/a.c": SPDX}), [])

    def test_suppression_pragma_fails_even_when_frozen(self):
        data = GUARDED + b"#pragma GCC diagnostic ignored \"-Wswitch\"\n"
        self.assertEqual(self.rules({"o/a.h": data}), ["pragma"])
        self.assertEqual(self.rules({"o/independent_tests/a.h": data}), ["pragma"])
        for line in (b'_Pragma("GCC diagnostic ignored \\"-Wswitch\\"")\n', b"#pragma warning(disable : 4100)\n"):
            self.assertEqual(self.rules({"o/a.h": GUARDED + line}), ["pragma"], line)
        for line in (b"#pragma GCC diagnostic push\n", b'_Pragma("once")\n'):
            self.assertEqual(self.rules({"o/a.h": GUARDED + line}), [], line)

    def test_size_applies_to_all_c_family_sources_even_when_frozen(self):
        self.assertEqual(self.rules({"o/a.cpp": SPDX + b"\n" * 998}), [])
        self.assertEqual(self.rules({"o/a.cpp": SPDX + b"\n" * 999}), ["size"])
        self.assertEqual(self.rules({"o/independent_tests_m2/a.c": b"\n" * 1000}), ["size"])

    def test_independent_tests_are_frozen(self):
        self.assertEqual(self.rules({"o/independent_tests_m3/a.h": b"int a;\n"}), [])

    def test_seal_exempts_only_matching_bytes(self):
        frozen = b"int sealed;\n"
        digest = hashlib.sha256(frozen).hexdigest().encode()
        seal = digest + b"  o/a.c\n"
        self.assertEqual(self.rules({"o/a.c": frozen, "o/SEAL.sha256": seal}), [])
        self.assertEqual(self.rules({"o/a.c": frozen + b"int changed;\n",
                                     "o/SEAL.sha256": seal}), ["license"])
        relative = digest + b"  a.c\n"
        self.assertEqual(self.rules({"o/a.c": frozen, "o/SEAL.sha256": relative}), [])

    def test_native_clients_select_adapters_through_the_helper(self):
        direct = SPDX + b"void f(void) { options.forceFallbackAdapter = WGPU_TRUE; }\n"
        built = {"runtime/c/Makefile": b"T = native/tests/client.c native/tests/backend_selection.c vulkan/tests/client.c\n"}
        self.assertEqual(self.rules({**built, "runtime/c/native/tests/client.c": direct}), ["adapter"])
        cpu = SPDX + b"int f(int t) { return t == WGPUAdapterType_CPU; }\n"
        self.assertEqual(self.rules({**built, "runtime/c/native/tests/client.c": cpu}), ["adapter"])
        self.assertEqual(self.rules({**built, "runtime/c/native/tests/backend_selection.c": direct}), [])
        self.assertEqual(self.rules({**built, "runtime/c/backends/vulkan/tests/client.c": direct}), [])

    def test_status_switches_have_no_default(self):
        body = b"int f(int x) { switch (%s) { case 1: return 1; default: return 2; } }\n"
        for value in (b"status", b"error->compiler_status", b"a.b->status", b"vk_status"):
            self.assertEqual(self.rules({"o/a.c": SPDX + body % value}), ["status"], value)
        for value in (b"result", b"status_count", b"f(status)"):
            self.assertEqual(self.rules({"o/a.c": SPDX + body % value}), [], value)
        nested = b"""int f(int status, int k) {
    switch (status) { /* default: */
    case 1: switch (k) { case 2: return 3; default: return 4; }
    case 2: puts("default: }"); break;
    }
    return 0;
}
"""
        self.assertEqual(self.rules({"o/a.c": SPDX + nested}), [])
        self.assertEqual(self.rules({"o/independent_tests/a.c": body % b"status"}), [])

    def test_every_test_source_is_built_by_something(self):
        client = SPDX + b"int main(void) { return 0; }\n"
        self.assertEqual(self.rules({"o/tests/client.c": client}), ["test"])
        self.assertEqual(self.rules({"o/tests/client.c": client,
                                     "o/Makefile": b"check:\n\tcc tests/client.c\n"}), [])
        self.assertEqual(self.rules({"o/tests/client.c": client,
                                     "o/tools/run.py": b"SOURCES = ['client.c']\n"}), [])
        self.assertEqual(self.rules({"o/independent_tests/tests/client.c": client}), [])

    def test_a_test_with_the_same_name_elsewhere_does_not_count(self):
        client = SPDX + b"int main(void) { return 0; }\n"
        files = {"o/tests/client.c": client, "p/tests/client.c": client,
                 "p/Makefile": b"check:\n\tcc tests/client.c\n"}
        self.assertEqual(self.check(files), ["test: o/tests/client.c: no Makefile or build script of its owner names it"])
        files["p/Makefile"] += b"\tcc ../o/tests/client.c\n"
        self.assertEqual(self.rules(files), [])

    def test_a_seal_does_not_excuse_a_test_that_nothing_runs(self):
        client = SPDX + b"int main(void) { return 0; }\n"
        seal = hashlib.sha256(client).hexdigest().encode() + b"  tests/client.c\n"
        self.assertEqual(self.rules({"o/tests/client.c": client, "o/SEAL.sha256": seal}), ["test"])

    def test_owner_flags(self):
        strict = b"CFLAGS = -std=c11 -Wall -Wextra -Wpedantic -Werror\n"
        self.assertEqual(self.rules({"o/Makefile": strict}), [])
        self.assertEqual(self.rules({"o/Makefile": b"CFLAGS += -std=c11 -Wall\n"}), ["flags"])
        self.assertEqual(self.rules({"o/Makefile": b"package:\n\ttrue\n"}), [])
        for line in (b"CFLAGS += -Wno-unused-parameter\n", b"CXXFLAGS = -O2 -Wno-attributes\n", b"CPPFLAGS += -w\n"):
            self.assertEqual(self.rules({"o/Makefile": strict + line}), ["flags"], line)
        self.assertEqual(self.rules({"o/Makefile": strict + b"x:\n\t$(CXX) -Wno-attributes host.cpp\n"}), [])

    def test_tmp_defaults(self):
        self.assertEqual(self.rules({"o/Makefile": b"BUILD ?= /tmp/doe-c-o\n"}), ["tmp"])
        self.assertEqual(self.rules({"o/sources.mk": b"OUT ?= /tmp/x\n"}), ["tmp"])
        self.assertEqual(self.rules({"o/sources.mk": b"OUT := /tmp/x\n"}), ["tmp"])
        self.assertEqual(self.rules({"o/sources.mk": b"OUT = /tmp/x\n"}), ["tmp"])
        self.assertEqual(self.rules({"o/Makefile": b"BUILD ?= $(DOE_C_TMP)/o\n"}), [])
        self.assertEqual(self.rules({"o/Makefile": b"BUILD := $(abspath $(BUILD))\n"}), [])


if __name__ == "__main__":
    unittest.main()
