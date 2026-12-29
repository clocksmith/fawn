"""Fresh-launch selection and scheduling work without launching a browser."""
from __future__ import annotations

from collections import Counter
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


class BrowserFreshLaunchTests(unittest.TestCase):
    def config(self, directory: Path, *, launch: dict | None = None) -> Path:
        path = directory / "config.json"
        path.write_text(json.dumps({
            "lock": str(directory / "gpu.lock"),
            "reps": 12,
            "pages": ["compute_atomic_canvas", "heavy_particles"],
            **({"launch": launch} if launch is not None else {}),
            "arms": [{"id": arm, "browserPath": "/unused/browser", "args": [],
                      "expectDoe": arm == "fawn_doe"}
                     for arm in ["chrome", "fawn_doe", "fawn_dawn"]],
        }), encoding="utf-8")
        return path

    def run_browser(self, directory: Path, *arguments: str,
                    environment: dict[str, str] | None = None,
                    launch: dict | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(ROOT / "bench/cli.py"), "browser", "--config",
             str(self.config(directory, launch=launch)), "--out", str(directory / "results"),
             *arguments], cwd=ROOT, capture_output=True, text=True,
            timeout=15, check=False, env=environment,
        )

    def test_single_page_iteration_has_only_three_launches(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            result = self.run_browser(directory, "--pages", "heavy_particles", "--reps", "1", "--dry-run")
            self.assertEqual(result.returncode, 0, result.stderr)
            plan = json.loads(result.stdout)
            self.assertEqual(plan["pages"], ["heavy_particles"])
            self.assertEqual(len(plan["schedule"]), 3)
            self.assertEqual({row["arm"] for row in plan["schedule"]}, {"chrome", "fawn_doe", "fawn_dawn"})
            self.assertFalse((directory / "results").exists())

    def test_six_repetitions_balance_arm_positions(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            result = self.run_browser(Path(temporary), "--pages", "compute_atomic_canvas", "--reps", "6", "--dry-run")
            self.assertEqual(result.returncode, 0, result.stderr)
            counts = Counter((row["arm"], row["position"]) for row in json.loads(result.stdout)["schedule"])
            self.assertEqual(len(counts), 9)
            self.assertEqual(set(counts.values()), {2})

    def test_headless_admission_is_explicit_and_invalid_modes_fail(self) -> None:
        cases = [({}, (), False), ({}, ("--headless",), True),
                 ({"headless": True}, (), True),
                 ({"headless": False}, ("--headless",), True)]
        for launch, flags, expected in cases:
            with self.subTest(launch=launch, flags=flags), tempfile.TemporaryDirectory() as temporary:
                result = self.run_browser(
                    Path(temporary), *flags, "--dry-run", launch=launch,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout).get("headless", False), expected)
        for mode in ("false", 1, None):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as temporary:
                result = self.run_browser(
                    Path(temporary), "--dry-run", launch={"headless": mode},
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("must be a boolean", result.stderr)

    @unittest.skipIf(os.name == "nt", "POSIX fake launcher control")
    def test_headless_launch_reaches_browser_without_requesting_focus(self) -> None:
        for headless in (False, True):
            with self.subTest(headless=headless), tempfile.TemporaryDirectory() as temporary:
                directory = Path(temporary)
                package = directory / "browser/chromium"
                module = package / "node_modules/playwright-core"
                module.mkdir(parents=True)
                (package / "package.json").write_text("{}", encoding="utf-8")
                (module / "index.js").write_text("""
const fs = require('node:fs');
exports.chromium = {launch: async options => {
  fs.writeFileSync(process.env.LAUNCH_OBSERVATION, JSON.stringify(options));
  let sessions = 0;
  const page = {
    on() {},
    async bringToFront() { throw Error('fixture requested focus'); },
    async goto() { throw Error('fixture reached navigation'); }
  };
  return {
    version() { return 'fixture'; },
    async newBrowserCDPSession() {
      if (++sessions > 1) throw Error('fixture CDP closed');
      return {send: async () => ({processInfo: []})};
    },
    async newContext() {
      return {addInitScript: async () => {}, newPage: async () => page};
    },
    async close() {}
  };
}};
""", encoding="utf-8")
                binary = directory / "browser-fixture"
                binary.write_bytes(b"fixture")
                lock = directory / "flock"
                lock.write_text('#!/bin/sh\nshift\nexec "$@"\n', encoding="utf-8")
                lock.chmod(0o755)
                config = json.loads(self.config(directory).read_text())
                config["launch"] = {"repoRoot": str(directory), "headless": headless}
                config["arms"] = [{"id": "fixture", "browserPath": str(binary),
                                   "args": [], "expectDoe": False}]
                config_path = directory / "config.json"
                config_path.write_text(json.dumps(config), encoding="utf-8")
                observed = directory / "observed.json"
                result = subprocess.run(
                    [sys.executable, str(ROOT / "bench/cli.py"), "browser",
                     "--config", str(config_path), "--out", str(directory / "results"),
                     "--pages", "compute_atomic_canvas", "--reps", "1"],
                    cwd=ROOT, capture_output=True, text=True, timeout=15,
                    env={**os.environ, "LAUNCH_OBSERVATION": str(observed),
                         "PATH": str(directory) + os.pathsep + os.environ["PATH"]},
                )
                self.assertNotEqual(result.returncode, 0)
                options = json.loads(observed.read_text())
                self.assertEqual(options["headless"], headless)
                self.assertTrue(options["chromiumSandbox"])
                receipt_path = directory / "results/launches/compute_atomic_canvas.fixture.r00.json"
                receipt = json.loads(receipt_path.read_text())
                errors = " ".join(f["error"] for f in receipt["failures"])
                self.assertIn("fixture reached navigation" if headless else "fixture requested focus", errors)

    def test_analysis_rejects_mixed_presentation_modes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            launches = directory / "launches"
            launches.mkdir()
            for rep, headless in enumerate((False, True)):
                receipt = {
                    "spec": {"page": "fixture", "arm": "chrome", "rep": rep,
                             "browserPath": "/fixture/browser", "args": [],
                             "headless": headless},
                    "ok": True,
                }
                (launches / f"r{rep}.json").write_text(json.dumps(receipt), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(ROOT / "bench/cli.py"), "browser-analyze", str(directory)],
                cwd=ROOT, capture_output=True, text=True, timeout=15,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Cannot combine headed and headless", result.stderr)
            self.assertFalse((directory / "summary.json").exists())

    def test_analysis_rejects_mixed_callback_injection_for_same_page(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            launches = directory / "launches"
            launches.mkdir()
            for rep, injection in enumerate((True, False)):
                receipt = {"spec": {"page": "heavy_particles", "arm": "fawn_doe", "rep": rep,
                                    "browserPath": "/fixture/browser", "args": [],
                                    "autoCompletion": injection}, "ok": True}
                (launches / f"r{rep}.json").write_text(json.dumps(receipt), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(ROOT / "bench/cli.py"), "browser-analyze", str(directory)],
                cwd=ROOT, capture_output=True, text=True, timeout=15,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Cannot combine injected and non-injected", result.stderr)
            self.assertFalse((directory / "summary.json").exists())

    def test_analysis_rejects_mixed_particle_sampling(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            launches = directory / "launches"
            launches.mkdir()
            for rep, enabled in enumerate((True, False)):
                receipt = {"spec": {"page": "heavy_particles", "arm": "fawn_doe", "rep": rep,
                                    "browserPath": "/fixture/browser", "args": [],
                                    "particleOracle": enabled}, "ok": True}
                (launches / f"r{rep}.json").write_text(json.dumps(receipt), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(ROOT / "bench/cli.py"), "browser-analyze", str(directory)],
                cwd=ROOT, capture_output=True, text=True, timeout=15,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Cannot combine particle oracle instrumentation", result.stderr)

    def test_analysis_rejects_mixed_tracing(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            launches = directory / "launches"
            launches.mkdir()
            for rep, enabled in enumerate((True, False)):
                receipt = {"spec": {"page": "heavy_particles", "arm": "fawn_doe", "rep": rep,
                                    "browserPath": "/fixture/browser", "args": [],
                                    "trace": enabled}, "ok": True}
                (launches / f"r{rep}.json").write_text(json.dumps(receipt), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(ROOT / "bench/cli.py"), "browser-analyze", str(directory)],
                cwd=ROOT, capture_output=True, text=True, timeout=15,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Cannot combine traced and untraced", result.stderr)

    def test_analysis_rejects_mixed_trace_profiles(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            launches = directory / "launches"
            launches.mkdir()
            for rep, profile in enumerate(("default", "e0")):
                receipt = {"spec": {"page": "heavy_particles", "arm": "chrome", "rep": rep,
                                    "browserPath": "/fixture/browser", "args": [],
                                    "trace": True, "traceProfile": profile}, "ok": True}
                (launches / f"r{rep}.json").write_text(json.dumps(receipt), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(ROOT / "bench/cli.py"), "browser-analyze", str(directory)],
                cwd=ROOT, capture_output=True, text=True, timeout=15,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Cannot combine traced and untraced", result.stderr)

    def test_analysis_rejects_trace_profile_different_from_launch(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            launches = directory / "launches"
            launches.mkdir()
            receipt = {"spec": {"page": "heavy_particles", "arm": "chrome", "rep": 0,
                                "browserPath": "/fixture/browser", "args": [],
                                "trace": True, "traceProfile": "e0"},
                       "trace": {"profile": "default"}, "ok": True}
            (launches / "r.json").write_text(json.dumps(receipt), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(ROOT / "bench/cli.py"), "browser-analyze", str(directory)],
                cwd=ROOT, capture_output=True, text=True, timeout=15,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Trace profile differs from launch specification", result.stderr)

    def test_analysis_aggregates_e0_trace_metrics_and_compositor_state(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            launches = directory / "launches"
            launches.mkdir()
            for rep in range(3):
                receipt = {
                    "spec": {"page": "heavy_particles", "arm": "chrome", "rep": rep,
                             "browserPath": "/fixture/browser", "args": [],
                             "headless": False, "trace": True, "traceProfile": "e0"},
                    "ok": True,
                    "compositorEnvironment": {"sampledAt": "post_window", "gpuCompositing": "enabled"},
                    "trace": {
                        "profile": "e0",
                        "e0Summary": {
                            "renderSurfaceReasonCounts": {"totalMax": 4, "listSizeMax": 5},
                            "canPassBeDrawnDirectly": {"bypassedCount": 12, "drawRenderPassCount": 30},
                            "blinkStyleLayout": {
                                "updateLayoutTree": {"totalMs": 3.5},
                                "layout": {"totalMs": 2.0, "dirtyObjectsMax": 7},
                            },
                            "gpuVizTiming": {
                                "drawFrame": {"p50Ms": 1.25, "p95Ms": 2.5},
                                "swapBuffers": {"p50Ms": 0.4},
                            },
                        },
                    },
                }
                (launches / f"chrome.{rep}.json").write_text(json.dumps(receipt), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(ROOT / "bench/cli.py"), "browser-analyze", str(directory)],
                cwd=ROOT, capture_output=True, text=True, timeout=15,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            summary = json.loads((directory / "summary.json").read_text(encoding="utf-8"))
            arm = summary["pages"]["heavy_particles"]["arms"]["chrome"]
            self.assertEqual(arm["gpuCompositingAfterGotoCounts"], {"enabled": 3})
            self.assertEqual(arm["metrics"]["e0_draw_frame_p50_ms:p50"]["value"], 1.25)
            self.assertEqual(arm["metrics"]["e0_bypass_rpdq_count:p50"]["value"], 12)
            self.assertEqual(arm["metrics"]["e0_render_surface_max:p50"]["value"], 4)
            self.assertEqual(arm["metrics"]["e0_render_surface_list_max:p50"]["value"], 5)
            self.assertEqual(arm["metrics"]["e0_dirty_objects_max:p50"]["value"], 7)

    def test_e0_trace_parser_attributes_sizes_and_handles_be_and_x_events(self) -> None:
        script = r"""
import assert from 'node:assert/strict';
import { summarizeTraceE0 } from './bench/browser/fresh_launch/trace_e0.mjs';

const events = [
  // Unrelated events carrying width/height MUST NOT be misattributed as render surfaces.
  { name: 'DecodeImage', ph: 'X', ts: 100, dur: 500, args: { width: 4096, height: 4096 } },
  { name: 'Paint', ph: 'X', ts: 200, dur: 300, args: { width: 1920, height: 1080 } },
  // Verified SkiaRenderer backing size event MUST be attributed with exact sourceEvent.
  { name: 'renderer.skia.render_pass_backings', ph: 'i', ts: 250, args: { value: 'allocate backing for render_pass 2, {"size":"640x480"}' } },
  // B/E paired events (UpdateLayoutTree + Layout + CalculateRenderPasses).
  { name: 'UpdateLayoutTree', ph: 'B', pid: 1, tid: 1, ts: 1000, args: {} },
  { name: 'UpdateLayoutTree', ph: 'E', pid: 1, tid: 1, ts: 2500, args: { elementCount: 18 } },
  { name: 'Layout', ph: 'B', pid: 1, tid: 1, ts: 3000, args: { beginData: { dirtyObjects: 9, totalObjects: 120, partialLayout: true } } },
  { name: 'Layout', ph: 'E', pid: 1, tid: 1, ts: 5000, args: {} },
  { name: 'LayerTreeHostImpl::CalculateRenderPasses', ph: 'B', pid: 1, tid: 2, ts: 6000, args: { 'render_surface_list.size()': 3 } },
  { name: 'LayerTreeHostImpl::CalculateRenderPasses', ph: 'E', pid: 1, tid: 2, ts: 6200, args: {} },
  // Instant cc/viz events + X complete events.
  { name: 'RenderSurfaceReasonCount', ph: 'i', ts: 6100, args: { total: 3 } },
  { name: 'RenderSurfaceReasonCount', ph: 'i', ts: 6101, args: { kOpacity: 2 } },
  { name: 'Bypass RPDQ', ph: 'i', ts: 6300, args: { render_pass_id: 2 } },
  { name: 'DirectRenderer::DrawFrame', ph: 'X', ts: 6400, dur: 1500, args: {} },
  { name: 'DirectRenderer::DrawRenderPass', ph: 'X', ts: 6500, dur: 400, args: { id: 1, NumberOfQuads: 12 } },
  { name: 'DirectRenderer::DrawRenderPass', ph: 'X', ts: 6900, dur: 300, args: { id: 3, NumberOfQuads: 4 } },
  { name: 'SkiaRenderer::DoDrawQuad', ph: 'X', ts: 6600, dur: 50, args: { material: 'kTextureContent' } },
];

const out = summarizeTraceE0(events);
assert.equal(out.surfaceSizes.uniqueCount, 1);
assert.equal(out.surfaceSizes.maxAreaPx, 640 * 480);
assert.equal(out.surfaceSizes.top[0].sourceEvent, 'renderer.skia.render_pass_backings');
assert.equal(out.blinkStyleLayout.updateLayoutTree.count, 1);
assert.equal(out.blinkStyleLayout.updateLayoutTree.totalMs, 1.5);
assert.equal(out.blinkStyleLayout.updateLayoutTree.elementCountMax, 18);
assert.equal(out.blinkStyleLayout.layout.count, 1);
assert.equal(out.blinkStyleLayout.layout.totalMs, 2.0);
assert.equal(out.blinkStyleLayout.layout.dirtyObjectsMax, 9);
assert.equal(out.blinkStyleLayout.layout.partialLayoutCount, 1);
assert.equal(out.renderSurfaceReasonCounts.totalMax, 3);
assert.equal(out.renderSurfaceReasonCounts.listSizeMax, 3);
assert.equal(out.renderSurfaceReasonCounts.byReason.kOpacity.max, 2);
assert.equal(out.canPassBeDrawnDirectly.bypassedCount, 1);
assert.equal(out.canPassBeDrawnDirectly.drawRenderPassCount, 2);
assert.equal(out.canPassBeDrawnDirectly.nonRootDrawRenderPassEstimate, 1);
assert.equal(out.canPassBeDrawnDirectly.bypassRateEstimate, 0.5);
assert.equal(out.gpuVizTiming.drawFrame.p50Ms, 1.5);

const nested = summarizeTraceE0([
  { name: 'UpdateLayoutTree', ph: 'B', pid: 1, tid: 1, ts: 100, args: { elementCount: 4 } },
  { name: 'Layout', ph: 'B', pid: 1, tid: 1, ts: 200 },
  { name: 'Layout', ph: 'B', pid: 1, tid: 2, ts: 250 },
  { ph: 'E', pid: 1, tid: 1, ts: 400 },
  { ph: 'E', pid: 1, tid: 1, ts: 500, args: { elementCount: 6 } },
  { ph: 'E', pid: 1, tid: 2, ts: 550 },
]);
assert.equal(nested.blinkStyleLayout.updateLayoutTree.elementCountSum, 6);
assert.equal(nested.blinkStyleLayout.updateLayoutTree.totalMs, 0.4);
assert.equal(nested.blinkStyleLayout.layout.totalMs, 0.5);
"""
        result = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=ROOT, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_headless_cannot_resume_a_headed_schedule(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            planned = self.run_browser(directory, "--dry-run")
            output = directory / "results"
            output.mkdir()
            schedule = output / "schedule.json"
            schedule.write_text(planned.stdout, encoding="utf-8")
            original = schedule.read_bytes()
            resumed = self.run_browser(directory, "--headless")
            self.assertNotEqual(resumed.returncode, 0)
            self.assertIn("Schedule changed", resumed.stderr)
            self.assertEqual(schedule.read_bytes(), original)
            self.assertFalse((output / "launches").exists())

    def test_provider_win_is_separate_from_stock_browser_loss(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            launches = directory / "launches"
            launches.mkdir()
            for arm, latency in (("chrome", 1), ("fawn_doe", 2), ("fawn_dawn", 4)):
                for rep in range(3):
                    receipt = {
                        "spec": {"page": "fixture", "arm": arm, "rep": rep,
                                 "browserPath": "/fixture/browser", "args": [],
                                 "headless": True},
                        "ok": True,
                        "samples": {"completionLatencyMs": [latency] * 3},
                    }
                    (launches / f"{arm}.{rep}.json").write_text(
                        json.dumps(receipt), encoding="utf-8",
                    )
            result = subprocess.run(
                [sys.executable, str(ROOT / "bench/cli.py"), "browser-analyze", str(directory)],
                cwd=ROOT, capture_output=True, text=True, timeout=15,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            summary = json.loads((directory / "summary.json").read_text())
            self.assertEqual(summary["presentationMode"], "headless")
            comparisons = summary["pages"]["fixture"]["comparisons"]
            metric = "completion_p50_ms:p50"
            stock = comparisons["fawn_doe/chrome"][metric]
            control = comparisons["fawn_doe/fawn_dawn"][metric]
            self.assertEqual((stock["ratio"], stock["verdict"]), (2, "loss"))
            self.assertEqual((control["ratio"], control["verdict"]), (0.5, "win"))
            self.assertIn("fawn_doe/fawn_dawn", result.stdout)

    def test_invalid_selection_and_repetitions_fail_before_output(self) -> None:
        for arguments in [("--pages", "missing"), ("--reps", "0"), ("--reps", "1.5")]:
            with self.subTest(arguments=arguments), tempfile.TemporaryDirectory() as temporary:
                directory = Path(temporary)
                result = self.run_browser(directory, *arguments, "--dry-run")
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((directory / "results").exists())

    @unittest.skipIf(os.name == "nt", "POSIX lock-process failure control")
    def test_failed_launch_process_is_not_success(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            lock = directory / "flock"
            lock.write_text("#!/bin/sh\nexit 17\n", encoding="utf-8")
            lock.chmod(0o755)
            result = self.run_browser(
                directory, "--pages", "compute_atomic_canvas", "--reps", "1",
                environment={**os.environ, "PATH": str(directory) + os.pathsep + os.environ["PATH"]},
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("exit=17", result.stdout)
            self.assertIn("failed launches", result.stdout)


if __name__ == "__main__":
    unittest.main()
