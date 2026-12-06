from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse
from unittest.mock import patch


REPO_ROOT = Path(__file__).resolve().parents[2]
SUPERSET_RUNNER = REPO_ROOT / "browser/chromium/scripts/run-browser-benchmark-superset.py"
LANE_PATHS = REPO_ROOT / "browser/chromium/scripts/lane-paths.sh"
PATCH_CHROMIUM_APP_DOE = REPO_ROOT / "browser/chromium/scripts/patch-chromium-app-doe.sh"
RUN_CONSUMER_BENCH = REPO_ROOT / "browser/chromium/scripts/run-consumer-bench.sh"
RUN_FAWN_RUNTIME_BENCH = REPO_ROOT / "browser/chromium/scripts/run-fawn-runtime-bench.sh"
RUN_WITH_LANE_DEFAULTS = REPO_ROOT / "browser/chromium/scripts/run-with-lane-defaults.sh"
PROJECTION_MANIFEST_GENERATOR = (
    REPO_ROOT / "browser/chromium/scripts/generate-browser-projection-manifest.py"
)
SYNC_RELEASE_ARTIFACTS_LOCAL = (
    REPO_ROOT / "browser/chromium/scripts/sync-release-artifacts-local.sh"
)
JS_RUNNERS = (
    REPO_ROOT / "browser/chromium/scripts/webgpu-playwright-smoke.mjs",
    REPO_ROOT / "browser/chromium/scripts/webgpu-playwright-layered-bench.mjs",
    REPO_ROOT / "browser/chromium/scripts/webgpu-playwright-ort-bench.mjs",
)


def _load_superset_runner() -> Any:
    spec = importlib.util.spec_from_file_location("run_browser_benchmark_superset", SUPERSET_RUNNER)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"failed to load module: {SUPERSET_RUNNER}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BrowserDoeLibDefaultTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.module = _load_superset_runner()

    def test_python_superset_uses_c_stage_and_keeps_legacy_selection_explicit(self) -> None:
        old_root = self.module.REPO_ROOT
        try:
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                scripts = root / "browser/chromium/scripts"
                scripts.mkdir(parents=True)
                shutil.copyfile(LANE_PATHS, scripts / LANE_PATHS.name)
                extension = self.module.host_doe_lib_extension()
                stage = root / "c-stage"
                library = stage / (
                    "bin/webgpu_doe_c.dll" if extension == "dll"
                    else f"lib/libwebgpu_doe_c.{extension}"
                )
                library.parent.mkdir(parents=True)
                legacy = (
                    root / "runtime/zig/zig-out/lib"
                    / f"libwebgpu_doe_full.{extension}"
                )
                legacy.parent.mkdir(parents=True)
                legacy.write_text("retained fixture; never loaded")
                self.module.REPO_ROOT = root
                env = {
                    "DOE_C_STAGE": str(stage), "FAWN_DOE_LIB": "",
                    "FAWN_CHROMIUM_LANE_DIR": str(scripts.parent),
                }
                with patch.dict(os.environ, env):
                    # A missing C library stays missing; discovery must not pick Zig.
                    self.assertEqual(self.module.default_doe_lib(), library)
                    library.write_text("C identity fixture; never loaded")
                    self.assertEqual(self.module.default_doe_lib(), library)
                    with patch.dict(
                        os.environ, {"FAWN_DOE_LIB": str(legacy)}
                    ):
                        self.assertEqual(self.module.default_doe_lib(), legacy)
                    missing = root / "missing-explicit-provider"
                    with patch.dict(
                        os.environ, {"FAWN_DOE_LIB": str(missing)}
                    ):
                        self.assertEqual(self.module.default_doe_lib(), missing)
        finally:
            self.module.REPO_ROOT = old_root

    def test_python_superset_runner_selects_host_workload_contract(self) -> None:
        metal_workloads, metal_manifest = self.module.host_benchmark_defaults("darwin")
        vulkan_workloads, vulkan_manifest = self.module.host_benchmark_defaults("linux")

        self.assertEqual(
            metal_workloads,
            self.module.REPO_ROOT
            / "bench/workloads/specialized/workloads.apple.metal.superset.json",
        )
        self.assertEqual(
            metal_manifest,
            self.module.REPO_ROOT
            / "browser/chromium/bench/generated/browser_projection_manifest.apple.metal.json",
        )
        self.assertEqual(
            vulkan_workloads,
            self.module.REPO_ROOT
            / "bench/workloads/specialized/workloads.amd.vulkan.superset.json",
        )
        self.assertEqual(
            vulkan_manifest,
            self.module.REPO_ROOT
            / "browser/chromium/bench/generated/browser_projection_manifest.json",
        )

    def test_projection_manifest_generation_is_stable_and_verifiable(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            out = Path(tmpdir) / "projection.json"
            command = [
                sys.executable,
                str(PROJECTION_MANIFEST_GENERATOR),
                "--workloads",
                str(
                    REPO_ROOT
                    / "bench/workloads/specialized/workloads.apple.metal.superset.json"
                ),
                "--rules",
                str(REPO_ROOT / "browser/chromium/bench/projection-rules.json"),
                "--out",
                str(out),
            ]
            first = subprocess.run(
                command,
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )
            first_bytes = out.read_bytes()
            second = subprocess.run(
                command,
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )
            second_bytes = out.read_bytes()
            verify = subprocess.run(
                [*command, "--verify"],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

            payload = json.loads(out.read_text(encoding="utf-8"))
            payload["projectionContractHash"] = "0" * 64
            out.write_text(f"{json.dumps(payload, indent=2)}\n", encoding="utf-8")
            stale_bytes = out.read_bytes()
            stale = subprocess.run(
                [*command, "--verify"],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(verify.returncode, 0, verify.stderr)
        self.assertEqual(first_bytes, second_bytes)
        self.assertIn("unchanged", second.stdout)
        self.assertIn("verify ok", verify.stdout)
        self.assertEqual(stale.returncode, 1)
        self.assertIn("output is stale", stale.stdout)
        self.assertNotEqual(stale_bytes, first_bytes)

    def test_layered_runner_bounds_every_scenario_with_a_typed_timeout(self) -> None:
        text = (
            REPO_ROOT / "browser/chromium/scripts/webgpu-playwright-layered-bench.mjs"
        ).read_text(encoding="utf-8")

        self.assertIn('statusCode: "scenario_controller_timeout"', text)
        self.assertIn("scenarioControllerDeadlineMs", text)
        self.assertIn("latestScenarioStage", text)
        self.assertIn("sample_${sampleIndex + 1}_submitted", text)
        self.assertNotIn("recycleTimedOutPage", text)
        # Timeout recovery must stop the cohort, exercised by the fake-driver
        # controls in test_browser_layered_completion (close is not a GPU fence).
        self.assertIn("const sourceOperationIterations = 1", text)
        self.assertIn("const dispatchesPerSample = computeConfig.dispatchRepeat", text)
        self.assertNotIn(
            "const dispatchesPerSample = dispatchIters * computeConfig.dispatchRepeat",
            text,
        )
        self.assertNotIn('if (template !== "fawn_visual_resource")', text)

    def test_shell_wrapper_routes_default_pipeline_cache_to_ignored_lane_output(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            lane = root / "lane"
            fake_bin = root / "bin"
            lane.mkdir()
            fake_bin.mkdir()
            fake_python = fake_bin / "python3"
            fake_python.write_text(
                '#!/usr/bin/env bash\nprintf "%s\\n" "${DOE_PIPELINE_CACHE_DIR}"\n',
                encoding="utf-8",
            )
            fake_python.chmod(0o755)
            env = os.environ.copy()
            env["PATH"] = f"{fake_bin}:{env['PATH']}"
            env["FAWN_CHROMIUM_LANE_DIR"] = str(lane)
            env.pop("DOE_PIPELINE_CACHE_DIR", None)
            completed = subprocess.run(
                [
                    "bash",
                    str(RUN_WITH_LANE_DEFAULTS),
                    "bench",
                    "--skip-run",
                ],
                cwd=REPO_ROOT,
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )

            expected = lane / "out/cache/doe/pipeline_cache"
            self.assertEqual(completed.returncode, 0, completed.stderr)
            self.assertEqual(completed.stdout.strip(), str(expected))
            self.assertTrue(expected.is_dir())

    def test_sync_release_artifacts_preserves_release_args_evidence(self) -> None:
        self.assertIn(
            'sync_entry "args.gn"',
            SYNC_RELEASE_ARTIFACTS_LOCAL.read_text(encoding="utf-8"),
        )
        self.assertIn(
            'sync_entry "fawn-release-build.json"',
            SYNC_RELEASE_ARTIFACTS_LOCAL.read_text(encoding="utf-8"),
        )

    def test_python_superset_runner_formats_score_with_both_sides_and_delta(self) -> None:
        line = self.module.format_score_line(
            {
                "overall": {
                    "baselineMode": "chrome",
                    "comparisonMode": "fawn",
                    "baselineScore": 55.799,
                    "comparisonScore": 44.2,
                    "comparisonDeltaPercent": -20.787,
                    "rowCount": 75,
                },
                "categoryBalancedOverall": {"comparisonDeltaPercent": -27.108},
            }
        )

        self.assertIn("chrome=55.80", line)
        self.assertIn("fawn=44.20", line)
        self.assertIn("delta=-20.79%", line)
        self.assertIn("category-balanced-delta=-27.11%", line)
        self.assertIn("rows=75", line)

    def test_python_superset_runner_classifies_browser_release_paths(self) -> None:
        self.assertEqual(
            self.module.browser_release_class(
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
            ),
            "stock_chrome_release",
        )
        self.assertEqual(
            self.module.browser_release_class("/Volumes/MACOS/fawn-browser/src/out/fawn_release/chrome"),
            "fawn_release",
        )
        self.assertEqual(
            self.module.browser_release_class("/Volumes/MACOS/fawn-browser/src/out/fawn_debug/chrome"),
            "fawn_debug",
        )

    def test_python_superset_runner_rejects_debug_browser_when_release_required(self) -> None:
        completed = subprocess.run(
            [
                sys.executable,
                str(SUPERSET_RUNNER),
                "--mode",
                "both",
                "--dawn-chrome",
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "--doe-chrome",
                "/Volumes/MACOS/fawn-browser/src/out/fawn_debug/chrome",
                "--require-browser-release-class",
                "--dry-run",
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(completed.returncode, 2)
        self.assertIn("browser release-class check failed", completed.stdout)
        self.assertIn("class=fawn_debug", completed.stdout)

    def test_python_superset_runner_rejects_fawn_release_without_args_when_required(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            chrome = root / "out/fawn_release/chrome"
            chrome.parent.mkdir(parents=True)
            chrome.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            chrome.chmod(0o755)
            completed = subprocess.run(
                [
                    sys.executable,
                    str(SUPERSET_RUNNER),
                    "--mode",
                    "doe",
                    "--doe-chrome",
                    str(chrome),
                    "--require-browser-release-class",
                    "--dry-run",
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(completed.returncode, 2)
        self.assertIn("missing release args evidence", completed.stdout)

    def test_python_superset_runner_rejects_fawn_release_debug_args_when_required(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            out_dir = root / "out/fawn_release"
            out_dir.mkdir(parents=True)
            chrome = out_dir / "chrome"
            chrome.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            chrome.chmod(0o755)
            (out_dir / "args.gn").write_text(
                "is_debug = true\n"
                "is_official_build = false\n",
                encoding="utf-8",
            )
            completed = subprocess.run(
                [
                    sys.executable,
                    str(SUPERSET_RUNNER),
                    "--mode",
                    "doe",
                    "--doe-chrome",
                    str(chrome),
                    "--require-browser-release-class",
                    "--dry-run",
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(completed.returncode, 2)
        self.assertIn("args mismatch", completed.stdout)
        self.assertIn("is_debug=true expected false", completed.stdout)

    def test_python_superset_runner_accepts_local_release_args_when_required(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            out_dir = root / "out/fawn_release"
            out_dir.mkdir(parents=True)
            chrome = out_dir / "chrome"
            chrome.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            chrome.chmod(0o755)
            (out_dir / "args.gn").write_text(
                "\n".join(
                    [
                        "is_debug = false",
                        "is_official_build = false",
                        "dcheck_always_on = false",
                        "chrome_pgo_phase = 0",
                        "symbol_level = 0",
                        "blink_symbol_level = 0",
                        "v8_symbol_level = 0",
                        "is_chrome_for_testing = false",
                        "is_chrome_for_testing_branded = false",
                        "is_chrome_branded = false",
                        "use_clang_modules = false",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            args_hash = self.module.hashlib.sha256(
                (out_dir / "args.gn").read_text(encoding="utf-8").encode("utf-8")
            ).hexdigest()
            (out_dir / "fawn-release-build.json").write_text(
                json.dumps(
                    {
                        "target": "chrome",
                        "releaseProfile": "local",
                        "argsSha256": args_hash,
                    }
                ),
                encoding="utf-8",
            )
            completed = subprocess.run(
                [
                    sys.executable,
                    str(SUPERSET_RUNNER),
                    "--mode",
                    "doe",
                    "--doe-chrome",
                    str(chrome),
                    "--require-browser-release-class",
                    "--required-fawn-release-profile",
                    "local",
                    "--skip-run",
                    "--dry-run",
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(completed.returncode, 0, completed.stdout + completed.stderr)

    def test_python_superset_runner_rejects_fawn_release_without_build_stamp(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            out_dir = root / "out/fawn_release"
            out_dir.mkdir(parents=True)
            chrome = out_dir / "chrome"
            chrome.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            chrome.chmod(0o755)
            (out_dir / "args.gn").write_text(
                "\n".join(
                    [
                        "is_debug = false",
                        "is_official_build = true",
                        "dcheck_always_on = false",
                        "chrome_pgo_phase = 0",
                        "symbol_level = 0",
                        "blink_symbol_level = 0",
                        "v8_symbol_level = 0",
                        "is_chrome_for_testing = false",
                        "is_chrome_for_testing_branded = false",
                        "is_chrome_branded = false",
                        "use_clang_modules = false",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            completed = subprocess.run(
                [
                    sys.executable,
                    str(SUPERSET_RUNNER),
                    "--mode",
                    "doe",
                    "--doe-chrome",
                    str(chrome),
                    "--require-browser-release-class",
                    "--skip-run",
                    "--dry-run",
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(completed.returncode, 2)
        self.assertIn("missing release build stamp", completed.stdout)

    def test_consumer_and_runtime_wrappers_require_release_class(self) -> None:
        self.assertIn(
            "--require-browser-release-class",
            RUN_CONSUMER_BENCH.read_text(encoding="utf-8"),
        )
        self.assertIn(
            'FAWN_CONSUMER_REQUIRED_FAWN_RELEASE_PROFILE:-official',
            RUN_CONSUMER_BENCH.read_text(encoding="utf-8"),
        )
        self.assertIn(
            '--required-fawn-release-profile "${required_fawn_release_profile}"',
            RUN_CONSUMER_BENCH.read_text(encoding="utf-8"),
        )
        self.assertIn(
            "--require-browser-release-class",
            RUN_FAWN_RUNTIME_BENCH.read_text(encoding="utf-8"),
        )
        self.assertIn(
            "--required-fawn-release-profile any",
            RUN_FAWN_RUNTIME_BENCH.read_text(encoding="utf-8"),
        )
        self.assertIn(
            "--mode-schedule paired-balanced",
            RUN_FAWN_RUNTIME_BENCH.read_text(encoding="utf-8"),
        )
        self.assertIn(
            "--strict-run",
            RUN_FAWN_RUNTIME_BENCH.read_text(encoding="utf-8"),
        )
        lane_defaults = RUN_WITH_LANE_DEFAULTS.read_text(encoding="utf-8")
        self.assertIn('FAWN_BACKEND_LANE="vulkan_doe_app"', lane_defaults)
        self.assertIn('FAWN_BACKEND_LANE="metal_doe_app"', lane_defaults)
        self.assertIn('FAWN_BACKEND_LANE="d3d12_doe_app"', lane_defaults)

    def test_shell_lane_candidates_select_only_the_c_stage(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory) / "C stage with spaces"
            extension = self.module.host_doe_lib_extension()
            library = stage / (
                "bin/webgpu_doe_c.dll" if extension == "dll"
                else f"lib/libwebgpu_doe_c.{extension}"
            )
            env = {**os.environ, "DOE_C_STAGE": str(stage)}
            result = subprocess.run(
                ["bash", "-c", 'source "$1"; fawn_default_doe_lib_candidates',
                 "lane-control", str(LANE_PATHS)], env=env,
                check=True, capture_output=True, text=True, timeout=10,
            )
            self.assertEqual(result.stdout.splitlines(), [str(library)])

    def test_app_refresh_invokes_c_builder_and_passes_its_stage_to_patcher(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            scripts = root / "browser/chromium/scripts"
            scripts.mkdir(parents=True)
            for source in (
                LANE_PATHS,
                REPO_ROOT / "browser/chromium/scripts/refresh-doe-app.sh",
            ):
                shutil.copyfile(source, scripts / source.name)
            fake_bin = root / "bin"
            fake_bin.mkdir()
            uname = fake_bin / "uname"
            uname.write_text("#!/bin/sh\nprintf 'Darwin\\n'\n")
            uname.chmod(0o755)
            builder = root / "builder-control.py"
            builder.write_text(
                f"#!{sys.executable}\n"
                "import json,os,sys\nfrom pathlib import Path\n"
                "log=Path(os.environ['FAWN_TEST_BUILD_ARGS'])\n"
                "log.write_text(json.dumps(sys.argv[1:]))\n"
                "stage=Path(sys.argv[sys.argv.index('--destination')+1])\n"
                "(stage/'lib').mkdir(parents=True)\n"
                "library=stage/'lib/libwebgpu_doe_c.dylib'\n"
                "library.write_text('path fixture; never loaded')\n"
            )
            builder.chmod(0o755)
            patcher = scripts / "patch-chromium-app-doe.sh"
            patcher.write_text(
                '#!/bin/sh\nprintf "%s\\n" "$@" > "$FAWN_TEST_PATCH_ARGS"\n'
            )
            patcher.chmod(0o755)
            stage = root / "C stage"
            app = root / "Fawn.app"
            app.mkdir()
            temporary = root / "tmp"
            temporary.mkdir()
            env = {
                **os.environ,
                "PATH": str(fake_bin) + os.pathsep + os.environ["PATH"],
                "FAWN_CHROMIUM_LANE_DIR": str(scripts.parent),
                "FAWN_DOE_LIB": "", "DOE_C_STAGE": str(stage),
                "PYTHON": str(builder), "TMPDIR": str(temporary),
                "FAWN_TEST_BUILD_ARGS": str(root / "build.json"),
                "FAWN_TEST_PATCH_ARGS": str(root / "patch.txt"),
            }
            result = subprocess.run(
                ["bash", str(scripts / "refresh-doe-app.sh"),
                 "--app", str(app)], env=env, capture_output=True,
                text=True, timeout=10, check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            args = json.loads((root / "build.json").read_text())
            self.assertEqual(
                args[0], str(root / "runtime/c/tools/build-native-package.py")
            )
            self.assertEqual(args[args.index("--repo") + 1], str(root))
            self.assertEqual(args[args.index("--ref") + 1], "HEAD")
            self.assertEqual(args[args.index("--destination") + 1], str(stage))
            self.assertEqual(
                (root / "patch.txt").read_text().splitlines(),
                ["--app", str(app), "--doe-lib",
                 str(stage / "lib/libwebgpu_doe_c.dylib"), "--force"],
            )

    def test_shell_lane_candidates_prefer_real_app_binary_before_launcher(self) -> None:
        proc = subprocess.run(
            [
                "bash",
                "-c",
                f"source {LANE_PATHS}; fawn_default_chrome_candidates | sed -n '2,3p'",
            ],
            check=True,
            capture_output=True,
            text=True,
        )

        lines = proc.stdout.strip().splitlines()
        self.assertGreaterEqual(len(lines), 2)
        self.assertTrue(lines[0].endswith("Fawn.app/Contents/MacOS/Chromium-real"))
        self.assertTrue(lines[1].endswith("Fawn.app/Contents/MacOS/Chromium"))

    def test_app_wrapper_refreshes_real_binary_after_incremental_relink(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            app = root / "Chromium.app"
            macos = app / "Contents/MacOS"
            resources = app / "Contents/Resources"
            macos.mkdir(parents=True)
            resources.mkdir(parents=True)
            (app / "Contents/Info.plist").write_text(
                """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleName</key><string>Chromium</string></dict></plist>
""",
                encoding="utf-8",
            )

            chromium = macos / "Chromium"
            real = macos / "Chromium-real"
            doe_lib = root / "libwebgpu_doe_full.dylib"
            doe_lib.write_bytes(b"doe")

            fake_bin = root / "bin"
            fake_bin.mkdir()
            uname = fake_bin / "uname"
            uname.write_text("#!/bin/sh\necho Darwin\n", encoding="utf-8")
            uname.chmod(0o755)
            env = {**os.environ, "PATH": f"{fake_bin}:{os.environ['PATH']}"}

            release_one = (
                '#!/bin/sh\n'
                'printf "%s\\n" "${DOE_SHARED_UPLOAD_LIST-unset}" '
                '"${DOE_SHARED_UPLOAD_TRACE-unset}" "$FAWN_TEST_CAPTURE"\n'
            )
            release_two = "#!/bin/sh\necho release-two\n"
            chromium.write_text(release_one, encoding="utf-8")
            chromium.chmod(0o755)

            command = [
                "bash",
                str(PATCH_CHROMIUM_APP_DOE),
                "--app",
                str(app),
                "--doe-lib",
                str(doe_lib),
            ]
            subprocess.run(command, cwd=REPO_ROOT, env=env, check=True, capture_output=True)
            self.assertEqual(real.read_text(encoding="utf-8"), release_one)
            self.assertIn('--use-webgpu-runtime=doe', chromium.read_text(encoding="utf-8"))

            launch_env = {
                **env,
                "DOE_SHARED_UPLOAD_LIST": "/experiment/weights",
                "DOE_SHARED_UPLOAD_TRACE": "0",
                "FAWN_TEST_CAPTURE": "preserved",
            }
            launch_env.pop("FAWN_DOE_LIB", None)
            for args in ([], ["--use-webgpu-runtime=dawn"]):
                result = subprocess.run([chromium, *args], env=launch_env, check=True, capture_output=True, text=True)
                self.assertEqual(result.stdout.splitlines(), ["unset", "unset", "preserved"])

            # A previous packaging pass left its wrapper in place beside the real binary.
            chromium.write_text(
                '#!/bin/sh\nSCRIPT_DIR="$(dirname "$0")"\nREAL_BINARY="${SCRIPT_DIR}/Chromium-real"\n'
                'exec "$REAL_BINARY" "$@"\n', encoding="utf-8",
            )
            subprocess.run(command, cwd=REPO_ROOT, env=env, check=True, capture_output=True)
            self.assertEqual(real.read_text(encoding="utf-8"), release_one)
            result = subprocess.run([chromium], env=launch_env, check=True, capture_output=True, text=True)
            self.assertEqual(result.stdout.splitlines(), ["unset", "unset", "preserved"])
            inode = chromium.stat().st_ino
            subprocess.run(command, cwd=REPO_ROOT, env=env, check=True, capture_output=True)
            self.assertEqual(chromium.stat().st_ino, inode)

            chromium.write_text(release_two, encoding="utf-8")
            chromium.chmod(0o755)
            subprocess.run(command, cwd=REPO_ROOT, env=env, check=True, capture_output=True)

            self.assertEqual(real.read_text(encoding="utf-8"), release_two)
            wrapper = chromium.read_text(encoding="utf-8")
            self.assertIn('REAL_BINARY="${SCRIPT_DIR}/Chromium-real"', wrapper)
            self.assertIn('--use-webgpu-runtime=doe', wrapper)

    def test_app_wrapper_keeps_runtime_when_app_is_relocated(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fawn app relocation ") as tmpdir:
            root = Path(tmpdir)
            app = root / "Original.app"
            macos = app / "Contents/MacOS"
            macos.mkdir(parents=True)
            (app / "Contents/Resources").mkdir()
            chromium = macos / "Chromium"
            chromium.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\n', encoding="utf-8")
            chromium.chmod(0o755)
            library = root / "libwebgpu_doe_full.dylib"
            library.write_bytes(b"selected runtime")
            fake_bin = root / "bin"
            fake_bin.mkdir()
            uname = fake_bin / "uname"
            uname.write_text("#!/bin/sh\necho Darwin\n", encoding="utf-8")
            uname.chmod(0o755)
            env = {**os.environ, "PATH": f"{fake_bin}:{os.environ['PATH']}"}
            env.pop("FAWN_DOE_LIB", None)
            subprocess.run([
                "bash", str(PATCH_CHROMIUM_APP_DOE), "--app", str(app),
                "--doe-lib", str(library),
            ], cwd=REPO_ROOT, env=env, check=True, capture_output=True)
            library.unlink()
            moved = root / "Moved with spaces.app"
            app.rename(moved)
            result = subprocess.run([
                str(moved / "Contents/MacOS/Chromium"), "--extra-argument=with spaces",
            ], env=env, check=True, capture_output=True, text=True)
            arguments = result.stdout.splitlines()
            runtime = next(value.split("=", 1)[1] for value in arguments
                           if value.startswith("--doe-webgpu-library-path="))
            bundled = Path(runtime).resolve()
            self.assertTrue(bundled.is_relative_to((moved / "Contents/Frameworks").resolve()))
            self.assertEqual(bundled.name, "libwebgpu_doe_full.dylib")
            self.assertEqual(bundled.read_bytes(), b"selected runtime")
            self.assertEqual(arguments[-1], "--extra-argument=with spaces")
            homepage = next(value.split("=", 1)[1] for value in arguments if value.startswith("--homepage="))
            entry = Path(unquote(urlparse(homepage).path)).resolve()
            self.assertTrue(entry.is_relative_to((moved / "Contents/Resources").resolve()))
            html = entry.read_text(encoding="utf-8")
            scripts = re.findall(r'<script[^>]+src=["\']([^"\']+)', html)
            inline = re.findall(r'<script(?![^>]*\bsrc\b)[^>]*>(.*?)</script>', html, re.DOTALL)
            self.assertTrue(scripts or any(body.strip() for body in inline),
                            "The launched homepage must contain or load its packaged scene code")
            for script in scripts:
                self.assertTrue((entry.parent / script).is_file(), script)
            default_profile = next(value for value in arguments if value.startswith("--user-data-dir="))
            self.assertEqual(default_profile, f"--user-data-dir={env['HOME']}/Library/Application Support/Fawn/doe-c")
            launcher = str(moved / "Contents/MacOS/Chromium")
            explicit_url = "https://example.invalid/target"
            headless = subprocess.check_output(
                [launcher, "--headless=new", "--dump-dom", explicit_url], env=env, text=True
            ).splitlines()
            self.assertNotIn("--new-window", headless)
            self.assertEqual(headless[-1], explicit_url)
            self.assertIn("--homepage=" + homepage, headless)
            dawn = subprocess.run([launcher, " -use-webgpu-runtime=dawn ", "--ordinary=keep"],
                                  env=env, check=True, capture_output=True, text=True).stdout.splitlines()
            self.assertIn("--use-webgpu-runtime=dawn", dawn)
            self.assertNotIn("--use-webgpu-runtime=doe", dawn)
            self.assertFalse(any(value.startswith("--doe-webgpu-library-path=") for value in dawn))
            self.assertIn(f"--user-data-dir={env['HOME']}/Library/Application Support/Fawn/dawn", dawn)
            named = subprocess.run([launcher, "--use-webgpu-runtime=doe", f"--doe-webgpu-library-path={bundled}"],
                                   env=env, check=True, capture_output=True, text=True).stdout.splitlines()
            named_paths = [value for value in named if value.startswith("--doe-webgpu-library-path=")]
            self.assertEqual(len(named_paths), 1)
            self.assertEqual(Path(named_paths[0].split("=", 1)[1]).resolve(), bundled.resolve())
            foreign = root / "libwebgpu_doe_full.dylib"
            foreign.write_bytes(b"selected runtime")
            explicit = subprocess.run([launcher, f"--user-data-dir={root}/explicit profile"],
                                      env=env, check=True, capture_output=True, text=True).stdout.splitlines()
            self.assertEqual(sum(value.startswith("--user-data-dir=") for value in explicit), 1)
            for rejected in [
                ["--use-webgpu-runtime=auto"],
                ["--use-webgpu-runtime=dawn", " -use-webgpu-runtime=doe "],
                [" -doe-webgpu-library-path=/foreign "],
                [f"--doe-webgpu-library-path={foreign}"],
                [f"--doe-webgpu-library-path={bundled}", f" -doe-webgpu-library-path={bundled} "],
                ["--use-webgpu-runtime=dawn", f"--doe-webgpu-library-path={bundled}"],
                ["--user-data-dir"], ["--user-data-dir=relative"],
                ["--user-data-dir=/one", " -user-data-dir=/two "],
            ]:
                result = subprocess.run([launcher, *rejected], env=env, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0, rejected)
                self.assertEqual(result.stdout, "", rejected)
            positional = subprocess.run([launcher, "--", "--use-webgpu-runtime=dawn"],
                                        env=env, check=True, capture_output=True, text=True).stdout.splitlines()
            self.assertEqual(positional[-2:], ["--", "--use-webgpu-runtime=dawn"])
            bundled.unlink()
            missing = subprocess.run([launcher], env=env, capture_output=True, text=True)
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("no fallback", missing.stderr)
            subprocess.run([launcher, "--use-webgpu-runtime=dawn"],
                           env=env, check=True, capture_output=True, text=True)

    def test_python_superset_runner_prefers_real_app_binary_before_launcher(self) -> None:
        old_root = self.module.REPO_ROOT
        old_env = os.environ.pop("FAWN_CHROME_BIN", None)
        try:
            with tempfile.TemporaryDirectory() as tmpdir:
                root = Path(tmpdir)
                app_dir = root / "browser/chromium/out/fawn_release_local/Fawn.app/Contents/MacOS"
                app_dir.mkdir(parents=True)
                launcher = app_dir / "Chromium"
                real = app_dir / "Chromium-real"
                launcher.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
                real.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
                launcher.chmod(0o755)
                real.chmod(0o755)
                self.module.REPO_ROOT = root

                self.assertEqual(self.module.default_chrome_binary(), real)
        finally:
            self.module.REPO_ROOT = old_root
            if old_env is not None:
                os.environ["FAWN_CHROME_BIN"] = old_env

    def test_playwright_help_reports_the_actual_c_default_or_explicit_legacy(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory) / "C stage with spaces"
            extension = self.module.host_doe_lib_extension()
            library = stage / (
                "bin/webgpu_doe_c.dll" if extension == "dll"
                else f"lib/libwebgpu_doe_c.{extension}"
            )
            library.parent.mkdir(parents=True)
            library.write_text("C path fixture; never loaded")
            legacy = Path(directory) / f"libwebgpu_doe_full.{extension}"
            legacy.write_text("explicit compatibility fixture; never loaded")
            for runner in JS_RUNNERS:
                for override in ("", str(legacy)):
                    with self.subTest(runner=runner.name, override=bool(override)):
                        result = subprocess.run(
                            ["node", str(runner), "--help"], cwd=REPO_ROOT,
                            env={**os.environ, "DOE_C_STAGE": str(stage),
                                 "FAWN_DOE_LIB": override},
                            capture_output=True, text=True, timeout=10,
                            check=False,
                        )
                        self.assertEqual(result.returncode, 0, result.stderr)
                        line = next(
                            x for x in result.stdout.splitlines()
                            if "--doe-lib PATH" in x
                        )
                        self.assertIn(f"default: {override or library}", line)

    def test_playwright_runners_prefer_real_app_binary_before_launcher(self) -> None:
        selector_text = (
            REPO_ROOT / "browser/chromium/scripts/browser-runtime-selector.mjs"
        ).read_text(encoding="utf-8")
        real_index = selector_text.index('"Fawn.app/Contents/MacOS/Chromium-real"')
        launcher_index = selector_text.index('"Fawn.app/Contents/MacOS/Chromium"')
        self.assertLess(real_index, launcher_index)
        for path in JS_RUNNERS:
            text = path.read_text(encoding="utf-8")
            self.assertIn("defaultChromePath", text, str(path))
            self.assertIn("defaultDoeLibPath", text, str(path))
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            app_dir = root / "browser/chromium/out/fawn_release_local/Fawn.app/Contents/MacOS"
            app_dir.mkdir(parents=True)
            launcher = app_dir / "Chromium"
            real = app_dir / "Chromium-real"
            launcher.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            real.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            script = (
                "import { defaultChromePath } from './browser/chromium/scripts/browser-runtime-selector.mjs';"
                f"console.log(defaultChromePath({{ root: {json.dumps(str(root))}, env: {{}} }}));"
            )
            completed = subprocess.run(
                ["node", "--input-type=module", "-e", script],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(Path(completed.stdout.strip()), real)

    def test_layered_runner_uses_cross_origin_isolation_for_timing_precision(self) -> None:
        text = JS_RUNNERS[1].read_text(encoding="utf-8")

        self.assertIn('"Cross-Origin-Embedder-Policy", "require-corp"', text)
        self.assertIn('"Cross-Origin-Opener-Policy", "same-origin"', text)
        self.assertIn('"Cross-Origin-Resource-Policy", "same-origin"', text)
        self.assertIn('"Cache-Control", "no-store"', text)

    def test_python_superset_runner_accepts_auto_without_doe_lib_dry_run(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            missing_lib = Path(tmpdir) / "missing-libwebgpu_doe_full.so"
            completed = subprocess.run(
                [
                    sys.executable,
                    str(SUPERSET_RUNNER),
                    "--mode",
                    "auto",
                    "--doe-lib",
                    str(missing_lib),
                    "--dry-run",
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("--mode auto", completed.stdout)

    def test_python_superset_runner_forwards_layered_iteration_knobs(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            chrome = root / "chrome"
            doe_lib = root / "libwebgpu_doe_full.dylib"
            chrome.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            chrome.chmod(0o755)
            doe_lib.write_text("", encoding="utf-8")
            completed = subprocess.run(
                [
                    sys.executable,
                    str(SUPERSET_RUNNER),
                    "--chrome",
                    str(chrome),
                    "--doe-lib",
                    str(doe_lib),
                    "--iters-upload",
                    "7",
                    "--iters-dispatch",
                    "8",
                    "--iters-render",
                    "9",
                    "--iters-pipeline",
                    "10",
                    "--iters-async-pipeline",
                    "11",
                    "--iters-workflow",
                    "12",
                    "--iters-texture",
                    "13",
                    "--mode-schedule",
                    "paired-balanced",
                    "--mode-schedule-repetitions",
                    "3",
                    "--dry-run",
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("--iters-upload 7", completed.stdout)
        self.assertIn("--iters-workflow 12", completed.stdout)
        self.assertIn("--iters-texture 13", completed.stdout)
        self.assertIn("--mode-schedule-repetitions 3", completed.stdout)

    def test_shell_bench_wrapper_accepts_auto_without_doe_lib_dry_run(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            chrome = root / "chrome"
            missing_lib = root / "missing-libwebgpu_doe_full.so"
            chrome.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            chrome.chmod(0o755)
            completed = subprocess.run(
                [
                    "bash",
                    str(REPO_ROOT / "browser/chromium/scripts/run-with-lane-defaults.sh"),
                    "bench",
                    "--mode",
                    "auto",
                    "--chrome",
                    str(chrome),
                    "--doe-lib",
                    str(missing_lib),
                    "--dry-run",
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("--mode auto", completed.stdout)


if __name__ == "__main__":
    unittest.main()
