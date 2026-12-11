#!/usr/bin/env python3
"""Release and drop-in gates resolve the packaged C provider; Zig is reference-only."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

from bench.lib import doe_c_package as package

ROOT = Path(__file__).resolve().parents[2]
DROPIN_GATE = ROOT / "bench/drop-in/dropin_gate.py"


def head() -> str:
    return subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=True
    ).stdout.strip()


class DoeCPackageTests(unittest.TestCase):
    def test_flavor_matches_exact_artifact_names(self) -> None:
        for name in ("libwebgpu_doe_c.so", "/x/lib/libwebgpu_doe_c.dylib", "C:\\x\\webgpu_doe_c.dll"):
            self.assertEqual(package.library_flavor(name), "doe-c", name)
        for name in ("runtime/zig/zig-out/lib/libwebgpu_doe.so", "libwebgpu_doe_full.dylib", "webgpu_doe.dll"):
            self.assertEqual(package.library_flavor(name), "doe-dropin", name)
        for name in ("libwebgpu_dawn.so", "libwebgpu_doe_c.so.bak", "doe-zig-runtime"):
            self.assertEqual(package.library_flavor(name), "unknown", name)

    def test_stage_is_committed_revision_or_explicit_override(self) -> None:
        stage = package.c_stage_root(ROOT, environ={})
        self.assertEqual(stage, ROOT / ".cache/doe-c-packages" / head())
        self.assertEqual(
            package.packaged_c_library("linux", ROOT, environ={}),
            stage / "lib/libwebgpu_doe_c.so",
        )
        self.assertEqual(
            package.packaged_c_compiler("darwin", ROOT, environ={}),
            stage / "lib/libdoe_compiler.dylib",
        )
        self.assertEqual(
            package.packaged_c_library("win32", ROOT, environ={}),
            stage / "bin/webgpu_doe_c.dll",
        )
        override = package.packaged_c_library("linux", ROOT, environ={"DOE_C_STAGE": "/tmp/stage"})
        self.assertEqual(override, Path("/tmp/stage").resolve() / "lib/libwebgpu_doe_c.so")

    def test_python_stage_matches_the_javascript_package_loader(self) -> None:
        script = (
            "const m = await import(process.argv[1]);"
            "console.log(JSON.stringify([m.cStageRoot(process.argv[2], {}), m.cLibraryName('linux'),"
            " m.cLibraryName('darwin'), m.cRuntimeDirectory('linux')]));"
        )
        loader = ROOT / "packages/doe-gpu/src/vendor/webgpu/platform-package.js"
        result = subprocess.run(
            ["node", "--input-type=module", "-e", script, loader.as_uri(), str(ROOT)],
            capture_output=True, text=True, check=True,
        )
        stage, linux, darwin, directory = json.loads(result.stdout)
        self.assertEqual(Path(stage), package.c_stage_root(ROOT, environ={}))
        self.assertEqual(linux, package.C_LIBRARY_NAMES["linux"])
        self.assertEqual(darwin, package.C_LIBRARY_NAMES["darwin"])
        self.assertEqual(directory, "lib")

    def test_role_admits_c_or_labeled_zig_reference_only(self) -> None:
        c_library = "/stage/lib/libwebgpu_doe_c.so"
        zig_library = "runtime/zig/zig-out/lib/libwebgpu_doe.so"
        self.assertEqual(package.provider_role_failure(c_library), "")
        self.assertIn("not a qualifying substitute", package.provider_role_failure(zig_library))
        self.assertIn("packaged C provider", package.provider_role_failure("libwebgpu_dawn.so"))
        self.assertEqual(package.provider_role_failure(zig_library, zig_reference=True), "")
        self.assertIn("requires a retained Zig", package.provider_role_failure(c_library, zig_reference=True))

    def test_gate_defaults_resolve_the_packaged_c_binaries(self) -> None:
        from bench.runners.blocking_gates_args import parse_args
        from bench.tools import check_browser_release_package_inputs as inputs

        with mock.patch.object(sys, "argv", ["run_blocking_gates.py"]):
            args = parse_args()
        expected = package.display_path(package.packaged_c_library())
        self.assertEqual(args.dropin_artifact, expected)
        runtime = package.display_path(package.packaged_c_library("linux"))
        compiler = package.display_path(package.packaged_c_compiler("linux"))
        self.assertEqual(args.browser_release_package_inputs_doe_runtime, runtime)
        self.assertEqual(args.browser_release_package_inputs_shader_compiler, compiler)
        self.assertEqual(inputs.DEFAULT_DOE_RUNTIME, runtime)
        self.assertEqual(inputs.DEFAULT_SHADER_COMPILER, compiler)
        for value in (args.dropin_artifact, runtime):
            self.assertEqual(package.library_flavor(value), "doe-c")
            if not os.environ.get("DOE_C_STAGE"):
                self.assertTrue(value.startswith(f".cache/doe-c-packages/{head()}/"), value)

    def test_dropin_gate_refuses_zig_before_running_any_suite(self) -> None:
        zig = "runtime/zig/zig-out/lib/libwebgpu_doe.so"
        result = subprocess.run(
            [sys.executable, str(DROPIN_GATE), "--artifact", zig, "--no-timestamp-output",
             "--report", os.devnull],
            cwd=ROOT, capture_output=True, text=True, check=False,
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("not a qualifying substitute", result.stdout)
        result = subprocess.run(
            [sys.executable, str(DROPIN_GATE), "--zig-reference", "--artifact",
             "/stage/lib/libwebgpu_doe_c.so", "--no-timestamp-output", "--report", os.devnull],
            cwd=ROOT, capture_output=True, text=True, check=False,
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("requires a retained Zig", result.stdout)

    def test_built_stage_library_is_the_manifest_bound_c_binary(self) -> None:
        """When a C package is staged (DOE_C_STAGE or the HEAD stage), its bytes match MANIFEST."""
        library = package.packaged_c_library()
        if not library.is_file():
            self.skipTest(f"no staged C package at {library}; run make -C runtime/c package")
        manifest = json.loads((library.parents[1] / "MANIFEST.json").read_text(encoding="utf-8"))
        key = f"{library.parent.name}/{library.name}"
        self.assertEqual(manifest["artifacts"][key], hashlib.sha256(library.read_bytes()).hexdigest())
        compiler = package.packaged_c_compiler()
        self.assertEqual(
            manifest["artifacts"][f"{compiler.parent.name}/{compiler.name}"],
            hashlib.sha256(compiler.read_bytes()).hexdigest(),
        )


if __name__ == "__main__":
    unittest.main()
