#!/usr/bin/env python3
"""Boundary tests for the mechanical C style rules, including frozen exemptions."""
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from check_style import MAX_GUARDS, run, tracked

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

    def test_adapter_inventory_includes_tracked_and_new_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            files = {
                "runtime/c/unit.c": SPDX,
                "runtime/bridge/ep/src/adapter.cc": SPDX,
                "runtime/js/transport.m": SPDX,
                "browser/chromium/bridge/view.h": GUARDED,
                "browser/chromium/tests/probe.inc": SPDX,
                "runtime/bridge/onnxruntime-ep/vendor/ort.h": b"vendor",
                "runtime/vendor/webgpu-headers/webgpu.h": b"vendor",
            }
            for name, data in files.items():
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            subprocess.run(["git", "-c", "core.autocrlf=false", "add", "runtime/bridge"], cwd=root, check=True)
            paths = tracked(root)
            self.assertEqual(paths, sorted(name for name in files if "/vendor/" not in name))
            self.assertEqual(run(root, paths), (5, []))

    def test_adapter_source_rules(self):
        for folder in ("runtime/bridge/webgpu-addon", "runtime/js", "browser/chromium/tests"):
            with self.subTest(folder=folder):
                self.assertEqual(self.rules({folder + "/a.cc": b"\n\n\n" + SPDX}), ["license"])
                self.assertEqual(self.rules({folder + "/a.h": SPDX}), ["guard"])
                self.assertEqual(self.rules({folder + "/a.cpp": SPDX + b"\n" * 999}), ["size"])
                for suppression in (b'#pragma clang diagnostic ignored "-Wx"',
                                    b'_Pragma("GCC diagnostic ignored \\"-Wx\\"")',
                                    b'__pragma(warning(disable: 4100))'):
                    self.assertEqual(self.rules({folder + "/a.m": SPDX + suppression}), ["pragma"])
                self.assertEqual(self.rules({folder + "/independent_tests/a.c": b""}), ["license"])

    def test_pragma_once_does_not_hide_nested_default(self):
        header = SPDX + b"#pragma once\n#ifndef SELECT_KERNEL\n#define SELECT_KERNEL 1\n#endif\n"
        self.assertEqual(self.rules({"runtime/bridge/unit.h": header}), ["condition"])

    def test_guard_classification_and_repetition(self):
        for path in ("runtime/c/native/src/unit.c", "runtime/bridge/unit.cc",
                     "browser/chromium/tests/unit.cpp", "runtime/js/adapter.m"):
            with self.subTest(path=path):
                known = SPDX + b"#if defined(_WIN32)\n#elif defined(__APPLE__)\n#endif\n"
                self.assertEqual(self.rules({path: known + b"/*\n#if FAKE\n*/\n"}), [])
                self.assertEqual(self.rules({path: known + b"#ifdef SELECT_KERNEL\n#endif\n"}), ["condition"])
                self.assertEqual(self.rules({path: known + b"#if defined(_WIN32) && \\\n"
                                             b"defined(OTHER_ALGO)\n#endif\n"}), ["condition"])
                repeated = SPDX + b"#ifdef _WIN32\n#endif\n" * MAX_GUARDS
                self.assertEqual(self.rules({path: repeated}), [])
                self.assertEqual(self.rules({path: repeated + b"#if !defined(_WIN32)\n#endif\n"}), ["condition"])
        self.assertEqual(self.rules({"runtime/js/u.h": GUARDED}), [])
        self.assertEqual(self.rules({"runtime/js/u.h": GUARDED + b"#ifdef ALGO\n#endif\n"}), ["condition"])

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

    def test_a_status_is_looked_at_or_dropped_on_purpose(self):
        header = GUARDED.replace(b"int unit;", b"doe_vk_status doe_open(int x);\nnative_failure close_all(void);")
        def rules(body: bytes, name: str = "o/src/a.c") -> list[str]:
            return self.rules({"o/a.h": header, name: SPDX + b"int f(int x) { " + body + b" }\n"})
        for body in (b"doe_open(x);", b"if (x) doe_open(g(x, h(1)));", b"if (x) return 1; else close_all();",
                     b"{ doe_open(\n x); }", b"switch (x) { case 1: doe_open(x); }",
                     b"switch (x) { default: doe_open(x); }", b"again: doe_open(x);", b"\n#if A\n doe_open(x);\n#endif\n", b"do doe_open(x); while (0);"):
            self.assertEqual(rules(body), ["dropped"], body)
        for body in (b"(void)doe_open(x);", b"( void ) doe_open(x);", b"return doe_open(x);", b"x = doe_open(x);", b"if (doe_open(x)) return 1;",
                     b"/* doe_open(x); */", b"return x ? doe_open(x) : 2;",
                     b"x = x ? doe_open(x) : doe_open(2);", b"other_open(x);",
                     b"return x &&\n doe_open(x);"):
            self.assertEqual(rules(body), [], body)
        self.assertEqual(rules(b"doe_open(x);", "o/independent_tests/a.c"), [])
        static = SPDX + b"static doe_vk_status start(int x) { return x; }\nint g(void) { start(1); return 0; }\n"
        hidden = SPDX + b"static void close_all(void) { }\nint k(void) { close_all(); return 0; }\n"
        self.assertEqual(self.check({"o/a.h": header, "o/a.c": hidden}), [])
        returns = GUARDED.replace(b"int unit;", b"const doe_vk_status doe_a(void);\nenum doe_status doe_b(void);")
        self.assertEqual(rules(b"doe_a(); doe_b();"), [])
        self.assertEqual(len(self.check({"o/a.h": returns, "o/a.c": SPDX + b"int f(void) { doe_a(); doe_b(); return 0; }\n"})), 2)
        other = SPDX + b"static void start(int x);\nint h(void) { start(1); return 0; }\n"
        self.assertEqual(self.check({"o/a.c": static, "o/b.c": other}),
                         ["dropped: o/a.c:3: the status of start is not looked at"])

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
        strict = b"CFLAGS = -std=c11 -Wall -Wextra -Wpedantic -Wconversion -Werror\n"
        self.assertEqual(self.rules({"o/Makefile": strict}), [])
        self.assertEqual(self.rules({"o/Makefile": strict.replace(b" -Wconversion", b"")}), ["flags"])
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
