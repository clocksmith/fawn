"""Tests for Apple Metal pipeline cache state in trace_meta -> runtimeIdentity.

Covers:
- _pipeline_cache_telemetry reader (nested object, legacy fallback, absent)
- _resolve_metal_cache_asymmetry follows the reported cache state
- default Apple Metal executor templates disable the pipeline cache
- explicit cache opt-in and no-cache executor templates
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]
BENCH_ROOT = REPO_ROOT / "bench"
for _path_entry in (str(REPO_ROOT), str(BENCH_ROOT)):
    if _path_entry not in sys.path:
        sys.path.insert(0, _path_entry)

from native_compare_modules.executor_registry import (
    resolve_executor_boundary,
    resolve_executor_command_template,
)
from native_compare_modules.run_artifact import (
    _pipeline_cache_telemetry,
    _resolve_metal_cache_asymmetry,
)


class _FakeWorkloadSpec:
    def __init__(self, *, in_manifest: bool) -> None:
        self.api = "metal"
        self.vendor = "apple"
        self.commands_path = (
            "examples/cached_kernel.json" if in_manifest else "examples/uncached_kernel.json"
        )
        self.path_asymmetry = False
        self.path_asymmetry_note = ""


class PipelineCacheTelemetryReaderTests(unittest.TestCase):
    def test_reads_nested_object(self) -> None:
        result = _pipeline_cache_telemetry(
            {
                "pipelineCache": {
                    "state": "enabled",
                    "reason": "default",
                    "warmupCount": 22,
                    "warmupNs": 12_345_000,
                }
            }
        )
        self.assertEqual(
            result,
            {
                "state": "enabled",
                "reason": "default",
                "warmupCount": 22,
                "warmupNs": 12_345_000,
            },
        )

    def test_falls_back_to_legacy_top_level(self) -> None:
        result = _pipeline_cache_telemetry(
            {"pipelineCacheWarmupCount": 5, "pipelineCacheWarmupNs": 1_000_000}
        )
        self.assertEqual(result["state"], "unknown")
        self.assertEqual(result["reason"], "unknown")
        self.assertEqual(result["warmupCount"], 5)
        self.assertEqual(result["warmupNs"], 1_000_000)

    def test_returns_none_when_absent(self) -> None:
        self.assertIsNone(_pipeline_cache_telemetry({}))
        self.assertIsNone(_pipeline_cache_telemetry({"unrelated": 7}))

    def test_partial_nested_fills_defaults(self) -> None:
        result = _pipeline_cache_telemetry({"pipelineCache": {"state": "disabled"}})
        self.assertEqual(result["state"], "disabled")
        self.assertEqual(result["reason"], "unknown")
        self.assertEqual(result["warmupCount"], 0)
        self.assertEqual(result["warmupNs"], 0)


class CacheAsymmetryResolverTests(unittest.TestCase):
    def setUp(self) -> None:
        patcher = mock.patch(
            "native_compare_modules.run_artifact.metal_cache_manifest"
        )
        self.mock_manifest = patcher.start()
        self.addCleanup(patcher.stop)
        self.mock_manifest.auto_path_asymmetry_note.return_value = "<auto note>"
        self.mock_manifest.PIPELINE_CACHE_NOTE = "<cache note>"
        self.mock_manifest.is_apple_metal_workload.return_value = True

    def resolve(self, *, in_manifest: bool, state: str) -> tuple[bool, str]:
        self.mock_manifest.workload_dispatches_cached_kernel.return_value = in_manifest
        return _resolve_metal_cache_asymmetry(
            workload_spec=_FakeWorkloadSpec(in_manifest=in_manifest),
            declared=False,
            declared_note="",
            pipeline_cache_state=state,
            pipeline_cache_reason="default",
        )

    def test_unknown_state_follows_the_archive_manifest(self) -> None:
        self.assertEqual(self.resolve(in_manifest=False, state="unknown"), (False, ""))
        self.assertEqual(self.resolve(in_manifest=True, state="unknown"), (True, "<auto note>"))

    def test_active_cache_is_flagged_for_every_workload(self) -> None:
        for in_manifest in (False, True):
            self.assertEqual(self.resolve(in_manifest=in_manifest, state="enabled"), (True, "<cache note>"))

    def test_manifest_workload_with_cli_flag_not_flagged(self) -> None:
        self.mock_manifest.workload_dispatches_cached_kernel.return_value = True
        flag, note = _resolve_metal_cache_asymmetry(
            workload_spec=_FakeWorkloadSpec(in_manifest=True),
            declared=False,
            declared_note="",
            pipeline_cache_state="disabled",
            pipeline_cache_reason="cli-flag",
        )
        self.assertFalse(flag)
        self.assertEqual(note, "")

    def test_manifest_workload_dawn_delegate_not_flagged(self) -> None:
        self.mock_manifest.workload_dispatches_cached_kernel.return_value = True
        flag, note = _resolve_metal_cache_asymmetry(
            workload_spec=_FakeWorkloadSpec(in_manifest=True),
            declared=False,
            declared_note="",
            pipeline_cache_state="disabled",
            pipeline_cache_reason="non-doe-backend",
        )
        self.assertFalse(flag)

    def test_manifest_workload_non_mac_not_flagged(self) -> None:
        self.mock_manifest.workload_dispatches_cached_kernel.return_value = True
        flag, _ = _resolve_metal_cache_asymmetry(
            workload_spec=_FakeWorkloadSpec(in_manifest=True),
            declared=False,
            declared_note="",
            pipeline_cache_state="disabled",
            pipeline_cache_reason="platform-unsupported",
        )
        self.assertFalse(flag)

    def test_declared_asymmetry_preserved_even_with_disabled_cache(self) -> None:
        self.mock_manifest.workload_dispatches_cached_kernel.return_value = True
        flag, note = _resolve_metal_cache_asymmetry(
            workload_spec=_FakeWorkloadSpec(in_manifest=True),
            declared=True,
            declared_note="UMA upload skips staging",
            pipeline_cache_state="disabled",
            pipeline_cache_reason="cli-flag",
        )
        self.assertTrue(flag)
        self.assertEqual(note, "UMA upload skips staging")

    def test_declared_asymmetry_preserved_when_not_in_manifest(self) -> None:
        self.mock_manifest.workload_dispatches_cached_kernel.return_value = False
        flag, note = _resolve_metal_cache_asymmetry(
            workload_spec=_FakeWorkloadSpec(in_manifest=False),
            declared=True,
            declared_note="UMA upload",
            pipeline_cache_state="enabled",
            pipeline_cache_reason="default",
        )
        self.assertTrue(flag)
        self.assertEqual(note, "UMA upload")


class NoCacheExecutorTemplateTests(unittest.TestCase):
    def test_default_metal_executors_run_without_a_pipeline_cache(self) -> None:
        for executor_id, runtime in (
            ("doe_c_direct_metal", "doe-c-runtime"),
            ("dawn_c_direct_metal", "dawn-c-runtime"),
        ):
            template = resolve_executor_command_template(executor_id)
            self.assertIn(runtime, template)
            # Both CLIs cache pipelines only in a directory they are given.
            self.assertNotIn("--pipeline-cache-dir", template)
            self.assertEqual(resolve_executor_boundary(executor_id), "commands")

    def test_cache_opt_in_executor_names_its_directory(self) -> None:
        template = resolve_executor_command_template("doe_c_direct_metal_cache")
        self.assertNotIn("--no-pipeline-cache", template)
        self.assertIn("--pipeline-cache-dir {pipeline_cache_dir}", template)

    def test_vulkan_package_cache_executors_set_explicit_cache_dir(self) -> None:
        for executor_id in (
            "doe_node_webgpu_prepared_resident_buffer_loads_vulkan_cache",
            "doe_bun_package_prepared_resident_buffer_loads_vulkan_cache",
        ):
            template = resolve_executor_command_template(executor_id)
            self.assertIn("DOE_PIPELINE_CACHE_DIR={pipeline_cache_dir}", template)
            self.assertIn("--resident-buffer-loads", template)
            self.assertEqual(resolve_executor_boundary(executor_id), "plan")


if __name__ == "__main__":
    unittest.main()
