#!/usr/bin/env python3
"""Validate browser benchmark superset projection and optional layered report coverage."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path, PurePosixPath
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[3]

VALID_PROJECTION_CLASSES = {"high", "medium", "non_projectable"}
VALID_LAYER_TARGETS = {"l1_browser_api", "l0_only"}
VALID_COMPARABILITY = {"strict", "component", "none"}
VALID_REQUIRED_STATUS = {"ok", "not_applicable"}
VALID_OPTIONAL_REQUIRED_STATUS = {"ok", "optional"}
VALID_L1_CLAIM_SCOPE = {"l1_strict_candidate", "l1_component_only", "l0_only_no_claim"}
VALID_L2_CLAIM_SCOPE = {"l2_component_only", "l2_diagnostic_only"}
VALID_RUNTIME_STATUS = {"ok", "fail", "unsupported", "l0_only"}
VALID_REPORT_MODES = {"dawn", "doe", "auto"}
VALID_SELECTED_RUNTIMES = {"dawn", "doe"}
VALID_MODE_SCHEDULES = {"grouped", "paired", "paired-balanced"}
VALID_POWER_PREFERENCES = {"default", "high-performance", "low-power"}
VALID_SOURCE_KERNEL_SUBMIT_POLICIES = {"iteration-batch-v1", "sample-batch-v1"}
NATIVE_METAL_TRACE_ID = "doe-metal-browser-command-path-v1"
NATIVE_METAL_TRACE_KIND = "doe_metal_browser_command_path_v1"
NATIVE_METAL_TRACE_NUMERIC_FIELDS = (
    "submissionCount",
    "sourceCommandBufferCount",
    "recordedCommandCount",
    "nativeCommandBufferCount",
    "commandBufferCreateNs",
    "commandEncodeNs",
    "commandCommitNs",
    "waitCompletedNs",
    "deferredCopyNs",
    "deferredResolveNs",
)
PROJECTION_MANIFEST_SCHEMA_VERSION = 7
COMPUTE_PROJECTION_DIRECT_DISPATCH = "generic_direct_dispatch_component"
COMPUTE_PROJECTION_EMPTY_DISPATCH = "generic_empty_dispatch_component"
COMPUTE_PROJECTION_INDIRECT_DISPATCH = "generic_indirect_dispatch_component"
COMPUTE_PROJECTION_SOURCE_KERNEL = "source_kernel_dispatch_v1"
COMPUTE_PROJECTION_SOURCE_KERNEL_ORACLE = "source_kernel_dispatch_oracle_v2"
VALID_COMPUTE_PROJECTIONS = {
    COMPUTE_PROJECTION_DIRECT_DISPATCH,
    COMPUTE_PROJECTION_EMPTY_DISPATCH,
    COMPUTE_PROJECTION_INDIRECT_DISPATCH,
    COMPUTE_PROJECTION_SOURCE_KERNEL,
    COMPUTE_PROJECTION_SOURCE_KERNEL_ORACLE,
}
SOURCE_KERNEL_BIND_GROUP_LAYOUT_MODE = "explicit_min_binding_size_v1"
SOURCE_KERNEL_READBACK_BINDING_POLICY = "first_writable_storage_binding_v1"
SOURCE_KERNEL_OUTPUT_ORACLE_KIND = "sha256_exact_v1"
SOURCE_KERNEL_OUTPUT_ORACLE_INITIALIZATION = "zero_fill_v1"
RENDER_OUTPUT_ORACLE_KIND = "rgba8_exact_rect_v1"
SOURCE_KERNEL_STORAGE_BUFFER_USAGE = ["STORAGE", "COPY_DST", "COPY_SRC"]
SOURCE_KERNEL_READBACK_SAMPLE_BYTES = 16
UINT32_BYTES = 4
INDIRECT_DISPATCH_ARGUMENT_WORDS = 3
INDIRECT_DISPATCH_ARGUMENT_BYTES = INDIRECT_DISPATCH_ARGUMENT_WORDS * UINT32_BYTES
VALID_RUNTIME_STATUS_CODES = {
    "ok": {"ok"},
    "fail": {"browser_launch_failed", "mode_setup_failed", "mode_execution_failed", "scenario_runtime_error", "uncaptured_gpu_error"},
    "unsupported": {
        "adapter_null",
        "api_unsupported",
        "launch_surface_unavailable",
        "mode_execution_unavailable",
        "runtime_mode_unavailable",
        "sandbox_constraint",
        "scenario_template_unknown",
        "webgpu_unavailable",
    },
    "l0_only": {"l0_only"},
}
VALID_HEX = set("0123456789abcdef")
VISUAL_RESOURCE_TEMPLATE = "fawn_visual_resource"
VISUAL_RESOURCE_PREFIXES = ("bench/browser/fixtures/fawn/", "browser/chromium/resources/")
VISUAL_RESOURCE_REQUIRED_METRICS = {"avgFrameMs", "p95FrameMs", "avgFps", "frameCount"}
CATEGORY_BY_DOMAIN = {
    "compute": "compute",
    "p0-compute": "compute",
    "copy": "memory",
    "upload": "memory",
    "resource": "resources",
    "p0-resource": "resources",
    "p1-resource-table": "resources",
    "p1-resource-table-macro": "resources",
    "pipeline": "pipeline",
    "pipeline-async": "pipeline",
    "render": "render",
    "p0-render": "render",
    "p0-render-macro": "render",
    "render-bundle": "render",
    "render-macro": "render",
    "surface": "surface",
    "texture-contract": "texture",
    "texture-macro": "texture",
    "texture-raster": "texture",
    "p1-capability": "capability",
    "p1-capability-macro": "capability",
    "p2-lifecycle": "lifecycle",
    "p2-lifecycle-macro": "lifecycle",
}
CATEGORY_BY_WORKFLOW_ID = {
    "startup_adapter_device": "startup",
    "canvas_reconfigure_resize": "canvas",
    "queue_submit_burst": "queue",
    "async_pipeline_burst": "pipeline",
    "fawn_visual_particle_trails": "visual",
    "fawn_visual_magnetic_fluids": "visual",
    "fawn_visual_prismatic_fluids": "visual",
}
PROMOTION_APPROVER_ROLES = {
    "browser_runtime_integration_owner",
    "browser_quality_owner",
    "browser_benchmark_methodology_owner",
    "module_contracts_owner",
    "coordinator",
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--workloads",
        default=str(REPO_ROOT / "bench/workloads/specialized/workloads.amd.vulkan.superset.json"),
        help="Path to core workload JSON.",
    )
    parser.add_argument(
        "--manifest",
        default=str(
            REPO_ROOT
            / "browser/chromium/bench/generated/browser_projection_manifest.json"
        ),
        help="Path to generated browser projection manifest JSON.",
    )
    parser.add_argument(
        "--workflows",
        default=str(
            REPO_ROOT / "browser/chromium/bench/workflows/browser-workflow-manifest.json"
        ),
        help="Path to browser workflow manifest JSON.",
    )
    parser.add_argument(
        "--report",
        default="",
        help="Optional layered browser report JSON for coverage checks.",
    )
    parser.add_argument(
        "--require-modes",
        default="",
        help="Comma-separated runtime modes required in report coverage checks (e.g. dawn,doe).",
    )
    parser.add_argument(
        "--promotion-approvals",
        default=str(
            REPO_ROOT
            / "browser/chromium/bench/workflows/browser-promotion-approvals.json"
        ),
        help="Path to promotion approval JSON used when --require-promotion-approvals is set.",
    )
    parser.add_argument(
        "--require-promotion-approvals",
        action="store_true",
        help="Require Track B contracts owner and coordinator approvals for promotion candidates.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="emit_json",
        help="Emit result JSON instead of text summary.",
    )
    return parser.parse_args()


def load_json(path: Path) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"invalid JSON object: {path}")
    return payload


def require_string(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"missing non-empty string: {label}")
    return value


def require_bool(value: Any, label: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"missing bool: {label}")
    return value


def require_hash_hex(value: Any, label: str) -> str:
    text = require_string(value, label)
    if len(text) != 64 or any(ch not in "0123456789abcdef" for ch in text):
        raise ValueError(f"invalid sha256 hex: {label}")
    return text


def is_hash_hex(value: Any) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(ch in VALID_HEX for ch in value)


def file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def payload_sha256(value: Any) -> str:
    canonical = json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def safe_repo_path(value: str) -> bool:
    path = PurePosixPath(value)
    return bool(value) and not path.is_absolute() and ".." not in path.parts


def resolve_repo_path(value: str) -> Path:
    return REPO_ROOT.joinpath(*PurePosixPath(value).parts).resolve()


def parse_workloads(workloads_payload: dict[str, Any]) -> list[dict[str, str]]:
    workloads_raw = workloads_payload.get("workloads")
    if not isinstance(workloads_raw, list) or not workloads_raw:
        raise ValueError("invalid workloads payload: missing non-empty workloads[]")

    rows: list[dict[str, str]] = []
    seen: set[str] = set()
    for index, workload_raw in enumerate(workloads_raw):
        if not isinstance(workload_raw, dict):
            raise ValueError(f"invalid workloads[{index}] object")
        workload_id = require_string(workload_raw.get("id"), f"workloads[{index}].id")
        name = require_string(workload_raw.get("name"), f"workloads[{index}].name")
        domain = require_string(workload_raw.get("domain"), f"workloads[{index}].domain")
        if workload_id in seen:
            raise ValueError(f"duplicate workload id: {workload_id}")
        seen.add(workload_id)
        rows.append({"id": workload_id, "name": name, "domain": domain})
    return rows


def parse_projection_manifest(manifest_payload: dict[str, Any]) -> dict[str, Any]:
    schema_version = manifest_payload.get("schemaVersion")
    if schema_version != PROJECTION_MANIFEST_SCHEMA_VERSION:
        raise ValueError(
            "invalid manifest schemaVersion: "
            f"expected {PROJECTION_MANIFEST_SCHEMA_VERSION}, got {schema_version}"
        )

    manifest = {
        "generatedAt": require_string(manifest_payload.get("generatedAt"), "manifest.generatedAt"),
        "sourceWorkloadsPath": require_string(
            manifest_payload.get("sourceWorkloadsPath"), "manifest.sourceWorkloadsPath"
        ),
        "sourceWorkloadsSha256": require_hash_hex(
            manifest_payload.get("sourceWorkloadsSha256"), "manifest.sourceWorkloadsSha256"
        ),
        "rulesPath": require_string(manifest_payload.get("rulesPath"), "manifest.rulesPath"),
        "rulesSha256": require_hash_hex(manifest_payload.get("rulesSha256"), "manifest.rulesSha256"),
        "projectionContractHash": require_hash_hex(
            manifest_payload.get("projectionContractHash"), "manifest.projectionContractHash"
        ),
    }

    source_count = manifest_payload.get("sourceWorkloadCount")
    if not isinstance(source_count, int) or source_count <= 0:
        raise ValueError("manifest.sourceWorkloadCount must be a positive integer")
    manifest["sourceWorkloadCount"] = source_count

    rows_raw = manifest_payload.get("rows")
    if not isinstance(rows_raw, list) or not rows_raw:
        raise ValueError("invalid manifest payload: missing non-empty rows[]")

    rows: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for index, row_raw in enumerate(rows_raw):
        if not isinstance(row_raw, dict):
            raise ValueError(f"invalid manifest rows[{index}] object")

        source_workload_id = require_string(
            row_raw.get("sourceWorkloadId"), f"rows[{index}].sourceWorkloadId"
        )
        row = {
            "sourceWorkloadId": source_workload_id,
            "sourceWorkloadName": require_string(
                row_raw.get("sourceWorkloadName"), f"rows[{index}].sourceWorkloadName"
            ),
            "domain": require_string(row_raw.get("domain"), f"rows[{index}].domain"),
            "projectionClass": require_string(
                row_raw.get("projectionClass"), f"rows[{index}].projectionClass"
            ),
            "layerTarget": require_string(
                row_raw.get("layerTarget"), f"rows[{index}].layerTarget"
            ),
            "scenarioTemplate": require_string(
                row_raw.get("scenarioTemplate"), f"rows[{index}].scenarioTemplate"
            ),
            "comparabilityExpectation": require_string(
                row_raw.get("comparabilityExpectation"),
                f"rows[{index}].comparabilityExpectation",
            ),
            "requiredStatus": require_string(
                row_raw.get("requiredStatus"), f"rows[{index}].requiredStatus"
            ),
            "claimScope": require_string(row_raw.get("claimScope"), f"rows[{index}].claimScope"),
            "claimLanguage": require_string(
                row_raw.get("claimLanguage"), f"rows[{index}].claimLanguage"
            ),
            "projectionNote": require_string(
                row_raw.get("projectionNote"), f"rows[{index}].projectionNote"
            ),
            "browserWorkload": parse_browser_workload(
                row_raw.get("browserWorkload"),
                f"rows[{index}].browserWorkload",
                row_raw.get("domain"),
            ),
        }

        if source_workload_id in seen_ids:
            raise ValueError(f"duplicate sourceWorkloadId in manifest: {source_workload_id}")
        seen_ids.add(source_workload_id)

        if row["projectionClass"] not in VALID_PROJECTION_CLASSES:
            raise ValueError(
                f"invalid projectionClass for {source_workload_id}: {row['projectionClass']}"
            )
        if row["layerTarget"] not in VALID_LAYER_TARGETS:
            raise ValueError(f"invalid layerTarget for {source_workload_id}: {row['layerTarget']}")
        if row["comparabilityExpectation"] not in VALID_COMPARABILITY:
            raise ValueError(
                "invalid comparabilityExpectation "
                f"for {source_workload_id}: {row['comparabilityExpectation']}"
            )
        if row["requiredStatus"] not in VALID_REQUIRED_STATUS:
            raise ValueError(
                f"invalid requiredStatus for {source_workload_id}: {row['requiredStatus']}"
            )
        if row["claimScope"] not in VALID_L1_CLAIM_SCOPE:
            raise ValueError(f"invalid claimScope for {source_workload_id}: {row['claimScope']}")

        if row["projectionClass"] in {"high", "medium"}:
            if row["layerTarget"] != "l1_browser_api":
                raise ValueError(
                    f"{source_workload_id} must target l1_browser_api for {row['projectionClass']}"
                )
            if row["scenarioTemplate"] == "none":
                raise ValueError(
                    f"{source_workload_id} must have non-none scenarioTemplate for {row['projectionClass']}"
                )
            if row["requiredStatus"] != "ok":
                raise ValueError(f"{source_workload_id} must use requiredStatus=ok")
        if row["projectionClass"] == "non_projectable":
            if row["layerTarget"] != "l0_only":
                raise ValueError(f"{source_workload_id} must be l0_only for non_projectable")
            if row["requiredStatus"] != "not_applicable":
                raise ValueError(
                    f"{source_workload_id} non_projectable must use requiredStatus=not_applicable"
                )
            if row["comparabilityExpectation"] != "none":
                raise ValueError(
                    f"{source_workload_id} non_projectable must use comparabilityExpectation=none"
                )
            if row["claimScope"] != "l0_only_no_claim":
                raise ValueError(f"{source_workload_id} non_projectable must use l0_only_no_claim")

        if (
            row["comparabilityExpectation"] == "strict"
            and row["claimScope"] != "l1_strict_candidate"
        ):
            raise ValueError(
                f"{source_workload_id} strict comparability requires "
                "l1_strict_candidate"
            )
        if (
            row["comparabilityExpectation"] == "strict"
            and not browser_workload_strict_comparable(row["browserWorkload"])
        ):
            raise ValueError(
                f"{source_workload_id} strict comparability requires "
                "sourceComparable=true, sourceClaimEligible=true, and benchmarkClass=comparable"
            )
        if (
            row["comparabilityExpectation"] == "component"
            and row["claimScope"] != "l1_component_only"
        ):
            raise ValueError(
                f"{source_workload_id} component comparability requires "
                "l1_component_only"
            )
        if (
            row["comparabilityExpectation"] != "strict"
            and row["browserWorkload"].get("benchmarkClass") == "comparable"
        ):
            raise ValueError(
                f"{source_workload_id} non-strict browser projection must not "
                "use benchmarkClass=comparable"
            )
        if row["comparabilityExpectation"] == "none" and row["claimScope"] != "l0_only_no_claim":
            raise ValueError(f"{source_workload_id} none comparability requires l0_only_no_claim")

        rows.append(row)

    manifest["rows"] = rows
    return manifest


def parse_browser_workload(value: Any, label: str, domain: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be an object")
    source_comparable = value.get("sourceComparable")
    source_claim_eligible = value.get("sourceClaimEligible")
    if not isinstance(source_comparable, bool):
        raise ValueError(f"{label}.sourceComparable must be a boolean")
    if not isinstance(source_claim_eligible, bool):
        raise ValueError(f"{label}.sourceClaimEligible must be a boolean")
    parsed: dict[str, Any] = {
        "sourceComparable": source_comparable,
        "sourceClaimEligible": source_claim_eligible,
    }
    benchmark_class = value.get("benchmarkClass")
    if isinstance(benchmark_class, str) and benchmark_class.strip():
        parsed["benchmarkClass"] = benchmark_class
    upload_bytes = value.get("uploadBytes")
    if upload_bytes is not None:
        if not isinstance(upload_bytes, int) or upload_bytes <= 0:
            raise ValueError(f"{label}.uploadBytes must be a positive integer")
        parsed["uploadBytes"] = upload_bytes
    if domain == "upload" and "uploadBytes" not in parsed:
        raise ValueError(f"{label}.uploadBytes is required for upload rows")
    compute_projection = value.get("computeProjection")
    if isinstance(compute_projection, str) and compute_projection.strip():
        parsed["computeProjection"] = compute_projection
    if domain == "compute" and parsed.get("computeProjection") not in VALID_COMPUTE_PROJECTIONS:
        raise ValueError(f"{label}.computeProjection is required for compute rows")
    if parsed.get("computeProjection") == COMPUTE_PROJECTION_DIRECT_DISPATCH:
        parsed["commandsPath"] = require_string(
            value.get("commandsPath"),
            f"{label}.commandsPath",
        )
        if not safe_repo_path(parsed["commandsPath"]):
            raise ValueError(f"{label}.commandsPath must be repo-relative")
        parsed["commandsSha256"] = require_hash_hex(
            value.get("commandsSha256"),
            f"{label}.commandsSha256",
        )
        parsed["directDispatchArgs"] = parse_dispatch_args(
            value.get("directDispatchArgs"),
            f"{label}.directDispatchArgs",
        )
    if parsed.get("computeProjection") == COMPUTE_PROJECTION_INDIRECT_DISPATCH:
        parsed["commandsPath"] = require_string(
            value.get("commandsPath"),
            f"{label}.commandsPath",
        )
        if not safe_repo_path(parsed["commandsPath"]):
            raise ValueError(f"{label}.commandsPath must be repo-relative")
        parsed["commandsSha256"] = require_hash_hex(
            value.get("commandsSha256"),
            f"{label}.commandsSha256",
        )
        parsed["indirectDispatchArgs"] = parse_dispatch_args(
            value.get("indirectDispatchArgs"),
            f"{label}.indirectDispatchArgs",
        )
    if parsed.get("computeProjection") in {
        COMPUTE_PROJECTION_SOURCE_KERNEL,
        COMPUTE_PROJECTION_SOURCE_KERNEL_ORACLE,
    }:
        parsed["bindGroupLayoutMode"] = require_string(
            value.get("bindGroupLayoutMode"),
            f"{label}.bindGroupLayoutMode",
        )
        if parsed["bindGroupLayoutMode"] != SOURCE_KERNEL_BIND_GROUP_LAYOUT_MODE:
            raise ValueError(
                f"{label}.bindGroupLayoutMode must be {SOURCE_KERNEL_BIND_GROUP_LAYOUT_MODE}"
            )
        parsed["readbackBindingPolicy"] = require_string(
            value.get("readbackBindingPolicy"),
            f"{label}.readbackBindingPolicy",
        )
        if parsed["readbackBindingPolicy"] != SOURCE_KERNEL_READBACK_BINDING_POLICY:
            raise ValueError(
                f"{label}.readbackBindingPolicy must be {SOURCE_KERNEL_READBACK_BINDING_POLICY}"
            )
        parsed["commandsPath"] = require_string(value.get("commandsPath"), f"{label}.commandsPath")
        if not safe_repo_path(parsed["commandsPath"]):
            raise ValueError(f"{label}.commandsPath must be repo-relative")
        parsed["commandsSha256"] = require_hash_hex(
            value.get("commandsSha256"),
            f"{label}.commandsSha256",
        )
        parsed["kernelPath"] = require_string(value.get("kernelPath"), f"{label}.kernelPath")
        if not safe_repo_path(parsed["kernelPath"]):
            raise ValueError(f"{label}.kernelPath must be repo-relative")
        parsed["kernelSha256"] = require_hash_hex(value.get("kernelSha256"), f"{label}.kernelSha256")
        parsed["dispatchX"] = require_positive_int(value.get("dispatchX"), f"{label}.dispatchX")
        parsed["dispatchY"] = require_positive_int(value.get("dispatchY"), f"{label}.dispatchY")
        parsed["dispatchZ"] = require_positive_int(value.get("dispatchZ"), f"{label}.dispatchZ")
        parsed["dispatchRepeat"] = require_positive_int(
            value.get("dispatchRepeat"),
            f"{label}.dispatchRepeat",
        )
        parsed["warmupDispatchCount"] = require_positive_int(
            value.get("warmupDispatchCount"),
            f"{label}.warmupDispatchCount",
            allow_zero=True,
        )
        parsed["storageBindings"] = parse_storage_bindings(
            value.get("storageBindings"),
            f"{label}.storageBindings",
        )
        if not any(
            binding["bufferBindingType"] == "storage" for binding in parsed["storageBindings"]
        ):
            raise ValueError(f"{label}.storageBindings must include a writable storage binding")
        if parsed.get("computeProjection") == COMPUTE_PROJECTION_SOURCE_KERNEL_ORACLE:
            parsed["outputOracle"] = parse_source_output_oracle(
                value.get("outputOracle"),
                parsed["storageBindings"],
                f"{label}.outputOracle",
            )
    if domain == "render":
        parsed["renderOutputOracle"] = parse_render_output_oracle(
            value.get("renderOutputOracle"),
            f"{label}.renderOutputOracle",
        )
    for key in ("textureWidth", "textureHeight", "mipLevelCount"):
        metric_value = value.get(key)
        if metric_value is not None:
            if not isinstance(metric_value, int) or metric_value <= 0:
                raise ValueError(f"{label}.{key} must be a positive integer")
            parsed[key] = metric_value
    if domain == "texture-contract":
        for key in ("textureWidth", "textureHeight", "mipLevelCount"):
            if key not in parsed:
                raise ValueError(f"{label}.{key} is required for texture-contract rows")
    return parsed


def parse_rgba8(value: Any, label: str) -> list[int]:
    if (
        not isinstance(value, list)
        or len(value) != 4
        or any(not isinstance(channel, int) or channel < 0 or channel > 255 for channel in value)
    ):
        raise ValueError(f"{label} must contain four byte values")
    return list(value)


def parse_render_output_oracle(value: Any, label: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be an object")
    if value.get("schemaVersion") != 1:
        raise ValueError(f"{label}.schemaVersion must be 1")
    if value.get("kind") != RENDER_OUTPUT_ORACLE_KIND:
        raise ValueError(f"{label}.kind must be {RENDER_OUTPUT_ORACLE_KIND}")
    width = require_positive_int(value.get("width"), f"{label}.width")
    height = require_positive_int(value.get("height"), f"{label}.height")
    bytes_per_row = require_positive_int(value.get("bytesPerRow"), f"{label}.bytesPerRow")
    if bytes_per_row < width * 4 or bytes_per_row % 256 != 0:
        raise ValueError(f"{label}.bytesPerRow must cover RGBA8 pixels and be 256-byte aligned")
    rect_raw = value.get("rect")
    if not isinstance(rect_raw, dict):
        raise ValueError(f"{label}.rect must be an object")
    rect = {
        "x": require_positive_int(rect_raw.get("x"), f"{label}.rect.x", allow_zero=True),
        "y": require_positive_int(rect_raw.get("y"), f"{label}.rect.y", allow_zero=True),
        "width": require_positive_int(rect_raw.get("width"), f"{label}.rect.width"),
        "height": require_positive_int(rect_raw.get("height"), f"{label}.rect.height"),
    }
    if rect["x"] + rect["width"] > width or rect["y"] + rect["height"] > height:
        raise ValueError(f"{label}.rect must fit inside the render target")
    return {
        "schemaVersion": 1,
        "kind": RENDER_OUTPUT_ORACLE_KIND,
        "width": width,
        "height": height,
        "bytesPerRow": bytes_per_row,
        "rect": rect,
        "insideRgba": parse_rgba8(value.get("insideRgba"), f"{label}.insideRgba"),
        "outsideRgba": parse_rgba8(value.get("outsideRgba"), f"{label}.outsideRgba"),
        "expectedSha256": require_hash_hex(
            value.get("expectedSha256"), f"{label}.expectedSha256"
        ),
        "referenceId": require_string(value.get("referenceId"), f"{label}.referenceId"),
    }


def browser_workload_strict_comparable(value: dict[str, Any]) -> bool:
    return (
        value.get("sourceComparable") is True
        and value.get("sourceClaimEligible") is True
        and value.get("benchmarkClass") == "comparable"
    )


def require_positive_int(value: Any, label: str, *, allow_zero: bool = False) -> int:
    minimum = 0 if allow_zero else 1
    if not isinstance(value, int) or value < minimum:
        if allow_zero:
            raise ValueError(f"{label} must be a non-negative integer")
        raise ValueError(f"{label} must be a positive integer")
    return value


def parse_dispatch_args(value: Any, label: str) -> list[dict[str, int]]:
    if not isinstance(value, list) or not value:
        raise ValueError(f"{label} must be a non-empty array")
    args_list: list[dict[str, int]] = []
    for index, raw in enumerate(value):
        if not isinstance(raw, dict):
            raise ValueError(f"{label}[{index}] must be an object")
        args_list.append(
            {
                "x": require_positive_int(raw.get("x"), f"{label}[{index}].x"),
                "y": require_positive_int(raw.get("y"), f"{label}[{index}].y"),
                "z": require_positive_int(raw.get("z"), f"{label}[{index}].z"),
            }
        )
    return args_list


def parse_storage_bindings(value: Any, label: str) -> list[dict[str, Any]]:
    if not isinstance(value, list) or not value:
        raise ValueError(f"{label} must be a non-empty array")
    bindings: list[dict[str, Any]] = []
    seen: set[tuple[int, int]] = set()
    for index, raw in enumerate(value):
        if not isinstance(raw, dict):
            raise ValueError(f"{label}[{index}] must be an object")
        group = require_positive_int(raw.get("group"), f"{label}[{index}].group", allow_zero=True)
        binding = require_positive_int(
            raw.get("binding"),
            f"{label}[{index}].binding",
            allow_zero=True,
        )
        key = (group, binding)
        if key in seen:
            raise ValueError(f"{label}[{index}] duplicates group/binding {group}/{binding}")
        seen.add(key)
        buffer_type = require_string(raw.get("bufferType"), f"{label}[{index}].bufferType")
        buffer_binding_type = require_string(
            raw.get("bufferBindingType"),
            f"{label}[{index}].bufferBindingType",
        )
        if buffer_binding_type not in {"storage", "read-only-storage"}:
            raise ValueError(f"{label}[{index}].bufferBindingType is unsupported")
        buffer_size = require_positive_int(
            raw.get("bufferSize"),
            f"{label}[{index}].bufferSize",
        )
        min_binding_size = require_positive_int(
            raw.get("minBindingSize"),
            f"{label}[{index}].minBindingSize",
        )
        if min_binding_size != buffer_size:
            raise ValueError(f"{label}[{index}].minBindingSize must equal bufferSize")
        bindings.append(
            {
                "group": group,
                "binding": binding,
                "bufferSize": buffer_size,
                "minBindingSize": min_binding_size,
                "bufferType": buffer_type,
                "bufferBindingType": buffer_binding_type,
            }
        )
    return bindings


def parse_source_output_oracle(
    value: Any,
    storage_bindings: list[dict[str, Any]],
    label: str,
) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be an object")
    if value.get("schemaVersion") != 1:
        raise ValueError(f"{label}.schemaVersion must be 1")
    kind = require_string(value.get("kind"), f"{label}.kind")
    if kind != SOURCE_KERNEL_OUTPUT_ORACLE_KIND:
        raise ValueError(f"{label}.kind must be {SOURCE_KERNEL_OUTPUT_ORACLE_KIND}")
    initialization = require_string(value.get("initialization"), f"{label}.initialization")
    if initialization != SOURCE_KERNEL_OUTPUT_ORACLE_INITIALIZATION:
        raise ValueError(
            f"{label}.initialization must be {SOURCE_KERNEL_OUTPUT_ORACLE_INITIALIZATION}"
        )
    binding_group = require_positive_int(
        value.get("bindingGroup"), f"{label}.bindingGroup", allow_zero=True
    )
    binding = require_positive_int(
        value.get("binding"), f"{label}.binding", allow_zero=True
    )
    if not any(
        candidate["group"] == binding_group
        and candidate["binding"] == binding
        and candidate["bufferBindingType"] == "storage"
        for candidate in storage_bindings
    ):
        raise ValueError(f"{label} must reference a writable storage binding")
    return {
        "schemaVersion": 1,
        "kind": kind,
        "initialization": initialization,
        "bindingGroup": binding_group,
        "binding": binding,
        "dispatchCount": require_positive_int(
            value.get("dispatchCount"), f"{label}.dispatchCount"
        ),
        "expectedSha256": require_hash_hex(
            value.get("expectedSha256"), f"{label}.expectedSha256"
        ),
        "referenceId": require_string(value.get("referenceId"), f"{label}.referenceId"),
    }


def parse_workflow_manifest(workflows_payload: dict[str, Any]) -> dict[str, Any]:
    schema_version = workflows_payload.get("schemaVersion")
    if schema_version != 3:
        raise ValueError(f"invalid workflow schemaVersion: expected 3, got {schema_version}")

    required_approvals_raw = workflows_payload.get("promotionGateRequiredApprovals")
    if not isinstance(required_approvals_raw, list) or not required_approvals_raw:
        raise ValueError("workflow manifest missing promotionGateRequiredApprovals[]")
    required_approvals: list[str] = []
    for index, role in enumerate(required_approvals_raw):
        role_value = require_string(role, f"promotionGateRequiredApprovals[{index}]")
        if role_value not in PROMOTION_APPROVER_ROLES:
            raise ValueError(f"invalid promotion approver role: {role_value}")
        if role_value in required_approvals:
            raise ValueError(f"duplicate promotion approver role: {role_value}")
        required_approvals.append(role_value)
    for role in sorted(PROMOTION_APPROVER_ROLES - set(required_approvals)):
        raise ValueError(f"workflow manifest missing promotion approver role: {role}")

    rows_raw = workflows_payload.get("rows")
    if not isinstance(rows_raw, list) or not rows_raw:
        raise ValueError("invalid workflow payload: missing non-empty rows[]")

    rows: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for index, row_raw in enumerate(rows_raw):
        if not isinstance(row_raw, dict):
            raise ValueError(f"invalid workflow rows[{index}] object")

        workflow_id = require_string(row_raw.get("id"), f"workflow.rows[{index}].id")
        if workflow_id in seen_ids:
            raise ValueError(f"duplicate workflow id: {workflow_id}")
        seen_ids.add(workflow_id)

        scenario_template = require_string(
            row_raw.get("scenarioTemplate"), f"workflow.rows[{index}].scenarioTemplate"
        )
        description = require_string(
            row_raw.get("description"), f"workflow.rows[{index}].description"
        )
        comparability = require_string(
            row_raw.get("comparabilityExpectation"),
            f"workflow.rows[{index}].comparabilityExpectation",
        )
        if comparability not in {"component", "none"}:
            raise ValueError(
                f"invalid workflow comparabilityExpectation for {workflow_id}: {comparability}"
            )

        metrics = row_raw.get("metrics")
        if not isinstance(metrics, list) or not metrics:
            raise ValueError(f"workflow metrics must be non-empty array for {workflow_id}")
        for metric_index, metric_name in enumerate(metrics):
            require_string(metric_name, f"workflow.rows[{index}].metrics[{metric_index}]")
        metric_names = {str(metric_name) for metric_name in metrics if isinstance(metric_name, str)}

        required = require_bool(row_raw.get("required"), f"workflow.rows[{index}].required")
        required_status = require_string(
            row_raw.get("requiredStatus"), f"workflow.rows[{index}].requiredStatus"
        )
        if required_status not in VALID_OPTIONAL_REQUIRED_STATUS:
            raise ValueError(
                f"invalid workflow requiredStatus for {workflow_id}: {required_status}"
            )
        if required and required_status != "ok":
            raise ValueError(f"workflow {workflow_id} required=true must use requiredStatus=ok")
        if not required and required_status != "optional":
            raise ValueError(
                f"workflow {workflow_id} required=false must use requiredStatus=optional"
            )

        claim_scope = require_string(
            row_raw.get("claimScope"), f"workflow.rows[{index}].claimScope"
        )
        if claim_scope not in VALID_L2_CLAIM_SCOPE:
            raise ValueError(f"invalid workflow claimScope for {workflow_id}: {claim_scope}")
        claim_language = require_string(
            row_raw.get("claimLanguage"), f"workflow.rows[{index}].claimLanguage"
        )

        if comparability == "component" and claim_scope != "l2_component_only":
            raise ValueError(f"workflow {workflow_id} component comparability requires l2_component_only")
        if comparability == "none" and claim_scope != "l2_diagnostic_only":
            raise ValueError(f"workflow {workflow_id} none comparability requires l2_diagnostic_only")

        workflow = {
            "id": workflow_id,
            "scenarioTemplate": scenario_template,
            "description": description,
            "comparabilityExpectation": comparability,
            "metrics": metrics,
            "required": required,
            "requiredStatus": required_status,
            "claimScope": claim_scope,
            "claimLanguage": claim_language,
        }

        resource_path = row_raw.get("resourcePath")
        if scenario_template == VISUAL_RESOURCE_TEMPLATE:
            resource_path = require_string(
                resource_path,
                f"workflow.rows[{index}].resourcePath",
            )
            if (
                not resource_path.startswith(VISUAL_RESOURCE_PREFIXES)
                or not resource_path.endswith(".html")
                or ".." in resource_path
            ):
                raise ValueError(
                    f"workflow {workflow_id} resourcePath must be a retained Fawn fixture or browser resource HTML path"
                )
            if not (REPO_ROOT / resource_path).is_file():
                raise ValueError(f"workflow {workflow_id} resourcePath does not exist: {resource_path}")
            missing_metrics = sorted(VISUAL_RESOURCE_REQUIRED_METRICS - metric_names)
            if missing_metrics:
                raise ValueError(
                    f"workflow {workflow_id} missing visual metrics: {', '.join(missing_metrics)}"
                )
            workflow["resourcePath"] = resource_path
            workflow["resourceSha256"] = file_sha256(REPO_ROOT / resource_path)
            dependencies = row_raw.get("resourceDependencies", [])
            if (not isinstance(dependencies, list) or any(not isinstance(path, str) for path in dependencies)
                    or len(set(dependencies)) != len(dependencies)):
                raise ValueError(f"workflow {workflow_id} resourceDependencies must be distinct paths")
            hashes = {}
            for dependency in dependencies:
                if (not isinstance(dependency, str) or not dependency.startswith(VISUAL_RESOURCE_PREFIXES)
                        or ".." in dependency or not (REPO_ROOT / dependency).is_file()):
                    raise ValueError(f"workflow {workflow_id} invalid resource dependency: {dependency}")
                hashes[dependency] = file_sha256(REPO_ROOT / dependency)
            workflow["resourceDependencies"] = hashes
        elif isinstance(resource_path, str) and resource_path.strip():
            raise ValueError(
                f"workflow {workflow_id} resourcePath is only valid for {VISUAL_RESOURCE_TEMPLATE}"
            )

        rows.append(workflow)

    return {
        "requiredApprovals": required_approvals,
        "rows": rows,
    }


def parse_promotion_approvals(approvals_payload: dict[str, Any]) -> dict[str, Any]:
    schema_version = approvals_payload.get("schemaVersion")
    if schema_version != 2:
        raise ValueError(f"invalid promotion approvals schemaVersion: {schema_version}")

    required_roles_raw = approvals_payload.get("requiredApprovals")
    if not isinstance(required_roles_raw, list) or not required_roles_raw:
        raise ValueError("promotion approvals missing requiredApprovals[]")
    required_roles: list[str] = []
    for index, role in enumerate(required_roles_raw):
        role_value = require_string(role, f"requiredApprovals[{index}]")
        if role_value not in PROMOTION_APPROVER_ROLES:
            raise ValueError(f"invalid required approval role: {role_value}")
        if role_value in required_roles:
            raise ValueError(f"duplicate required approval role: {role_value}")
        required_roles.append(role_value)

    approvals_raw = approvals_payload.get("approvals")
    if not isinstance(approvals_raw, dict):
        raise ValueError("promotion approvals missing approvals object")

    approvals: dict[str, dict[str, Any]] = {}
    for role in PROMOTION_APPROVER_ROLES:
        role_raw = approvals_raw.get(role)
        if not isinstance(role_raw, dict):
            raise ValueError(f"promotion approvals missing role object: {role}")
        approvals[role] = {
            "approved": require_bool(role_raw.get("approved"), f"approvals.{role}.approved"),
            "by": require_string(role_raw.get("by"), f"approvals.{role}.by")
            if role_raw.get("approved")
            else str(role_raw.get("by", "")),
            "at": require_string(role_raw.get("at"), f"approvals.{role}.at")
            if role_raw.get("approved")
            else str(role_raw.get("at", "")),
        }

    return {
        "requiredApprovals": required_roles,
        "approvals": approvals,
    }


def check_projection_completeness(
    workload_rows: list[dict[str, str]], manifest_rows: list[dict[str, Any]]
) -> list[str]:
    errors: list[str] = []

    workloads_by_id = {row["id"]: row for row in workload_rows}
    manifest_by_id = {row["sourceWorkloadId"]: row for row in manifest_rows}

    if len(workload_rows) != len(manifest_rows):
        errors.append(
            "projection row count mismatch: "
            f"workloads={len(workload_rows)} manifest={len(manifest_rows)}"
        )

    workload_ids = set(workloads_by_id.keys())
    manifest_ids = set(manifest_by_id.keys())
    missing = sorted(workload_ids - manifest_ids)
    extras = sorted(manifest_ids - workload_ids)
    if missing:
        errors.append(f"manifest missing workload ids: {', '.join(missing)}")
    if extras:
        errors.append(f"manifest has unknown workload ids: {', '.join(extras)}")

    for workload_id in sorted(workload_ids & manifest_ids):
        workload = workloads_by_id[workload_id]
        manifest = manifest_by_id[workload_id]

        if workload["domain"] != manifest["domain"]:
            errors.append(
                f"domain mismatch for {workload_id}: workloads={workload['domain']} manifest={manifest['domain']}"
            )

        if manifest["projectionClass"] in {"high", "medium"}:
            if manifest["layerTarget"] != "l1_browser_api":
                errors.append(
                    f"{workload_id}: high/medium row must target l1_browser_api "
                    f"(found {manifest['layerTarget']})"
                )
            if manifest["scenarioTemplate"] == "none":
                errors.append(f"{workload_id}: high/medium row has scenarioTemplate=none")

        if manifest["projectionClass"] == "non_projectable":
            if manifest["layerTarget"] != "l0_only":
                errors.append(f"{workload_id}: non_projectable row must target l0_only")

    return errors


def check_projection_hash_sync(
    manifest: dict[str, Any],
    workloads_path: Path,
) -> list[str]:
    errors: list[str] = []

    source_workloads_path = manifest["sourceWorkloadsPath"]
    if not safe_repo_path(source_workloads_path):
        errors.append(
            f"manifest sourceWorkloadsPath must be repo-relative: {source_workloads_path}"
        )
    else:
        manifest_workload_path = resolve_repo_path(source_workloads_path)
        if manifest_workload_path != workloads_path:
            errors.append(
                "manifest sourceWorkloadsPath drift: "
                f"manifest={manifest_workload_path} requested={workloads_path}"
            )

    if not workloads_path.exists():
        errors.append(f"workloads path not found: {workloads_path}")
        return errors

    current_workloads_hash = file_sha256(workloads_path)
    if current_workloads_hash != manifest["sourceWorkloadsSha256"]:
        errors.append(
            "source workload hash mismatch: "
            f"manifest={manifest['sourceWorkloadsSha256']} current={current_workloads_hash}"
        )

    rules_path_text = manifest["rulesPath"]
    if not safe_repo_path(rules_path_text):
        errors.append(f"manifest rulesPath must be repo-relative: {rules_path_text}")
        return errors

    rules_path = resolve_repo_path(rules_path_text)
    if not rules_path.exists():
        errors.append(f"rules path not found: {rules_path}")
        return errors

    current_rules_hash = file_sha256(rules_path)
    if current_rules_hash != manifest["rulesSha256"]:
        errors.append(
            "rules hash mismatch: "
            f"manifest={manifest['rulesSha256']} current={current_rules_hash}"
        )

    expected_projection_hash = payload_sha256(
        {
            "sourceWorkloadsSha256": manifest["sourceWorkloadsSha256"],
            "rulesSha256": manifest["rulesSha256"],
            "rows": manifest["rows"],
        }
    )
    if expected_projection_hash != manifest["projectionContractHash"]:
        errors.append(
            "projectionContractHash mismatch: "
            f"manifest={manifest['projectionContractHash']} computed={expected_projection_hash}"
        )

    if manifest["sourceWorkloadCount"] != len(manifest["rows"]):
        errors.append(
            "manifest sourceWorkloadCount mismatch: "
            f"sourceWorkloadCount={manifest['sourceWorkloadCount']} rows={len(manifest['rows'])}"
        )

    return errors


def check_source_kernel_hash_sync(manifest_rows: list[dict[str, Any]]) -> list[str]:
    errors: list[str] = []
    for row in manifest_rows:
        browser_workload = row.get("browserWorkload")
        if not isinstance(browser_workload, dict):
            continue
        if browser_workload.get("computeProjection") not in {
            COMPUTE_PROJECTION_SOURCE_KERNEL,
            COMPUTE_PROJECTION_SOURCE_KERNEL_ORACLE,
        }:
            continue
        workload_id = row["sourceWorkloadId"]
        for path_key, hash_key in (
            ("commandsPath", "commandsSha256"),
            ("kernelPath", "kernelSha256"),
        ):
            path_text = browser_workload[path_key]
            if not safe_repo_path(path_text):
                errors.append(f"{workload_id}: {path_key} must be repo-relative: {path_text}")
                continue
            path = resolve_repo_path(path_text)
            if not path.exists():
                errors.append(f"{workload_id}: {path_key} not found: {path_text}")
                continue
            current_hash = file_sha256(path)
            if current_hash != browser_workload[hash_key]:
                errors.append(
                    f"{workload_id}: {hash_key} mismatch: "
                    f"manifest={browser_workload[hash_key]} current={current_hash}"
                )
    return errors


def check_component_command_hash_sync(manifest_rows: list[dict[str, Any]]) -> list[str]:
    errors: list[str] = []
    for row in manifest_rows:
        browser_workload = row.get("browserWorkload")
        if not isinstance(browser_workload, dict):
            continue
        if browser_workload.get("computeProjection") not in {
            COMPUTE_PROJECTION_DIRECT_DISPATCH,
            COMPUTE_PROJECTION_INDIRECT_DISPATCH,
        }:
            continue
        workload_id = row["sourceWorkloadId"]
        path_text = browser_workload["commandsPath"]
        if not safe_repo_path(path_text):
            errors.append(f"{workload_id}: commandsPath must be repo-relative: {path_text}")
            continue
        path = resolve_repo_path(path_text)
        if not path.exists():
            errors.append(f"{workload_id}: commandsPath not found: {path_text}")
            continue
        current_hash = file_sha256(path)
        if current_hash != browser_workload["commandsSha256"]:
            errors.append(
                f"{workload_id}: commandsSha256 mismatch: "
                f"manifest={browser_workload['commandsSha256']} current={current_hash}"
            )
    return errors


def parse_required_modes(value: str) -> list[str]:
    if not value.strip():
        return []
    modes = [segment.strip() for segment in value.split(",") if segment.strip()]
    for mode in modes:
        if mode not in VALID_REPORT_MODES:
            raise ValueError(f"invalid mode in --require-modes: {mode}")
    return modes


def check_mode_result(
    mode_result: dict[str, Any],
    row_label: str,
    mode: str,
) -> list[str]:
    errors: list[str] = []

    status = mode_result.get("status")
    status_code = mode_result.get("statusCode")
    if status not in VALID_RUNTIME_STATUS:
        errors.append(f"{row_label}: invalid status for mode '{mode}': {status}")
        return errors
    if not isinstance(status_code, str) or not status_code.strip():
        errors.append(f"{row_label}: missing statusCode for mode '{mode}'")
        return errors
    if status_code not in VALID_RUNTIME_STATUS_CODES[status]:
        errors.append(
            f"{row_label}: invalid statusCode '{status_code}' for mode '{mode}' and status '{status}'"
        )
    return errors


def is_positive_number(value: Any) -> bool:
    return isinstance(value, int | float) and value > 0


def is_nonnegative_number(value: Any) -> bool:
    return isinstance(value, int | float) and value >= 0


def check_component_dispatch_timing_metrics(
    metrics: dict[str, Any],
    row_label: str,
    mode: str,
) -> list[str]:
    errors: list[str] = []
    for metric_key in ("dispatchElapsedMs", "encodeSubmitMs", "usPerOp"):
        if not is_positive_number(metrics.get(metric_key)):
            errors.append(
                f"{row_label}: metrics.{metric_key} must be positive for mode '{mode}'"
            )
    if not is_nonnegative_number(metrics.get("waitMs")):
        errors.append(f"{row_label}: metrics.waitMs must be non-negative for mode '{mode}'")
    return errors


def is_nonnegative_int(value: Any) -> bool:
    return isinstance(value, int) and value >= 0


def percentile(sorted_values: list[float], fraction: float) -> float:
    if not sorted_values:
        return 0.0
    index = min(
        len(sorted_values) - 1,
        max(0, int(math.ceil(len(sorted_values) * fraction)) - 1),
    )
    return sorted_values[index]


def summarize_sample_values(samples: list[Any]) -> dict[str, float] | None:
    numeric = [
        float(value)
        for value in samples
        if isinstance(value, int | float) and float(value) > 0
    ]
    if len(numeric) != len(samples) or not numeric:
        return None
    numeric.sort()
    return {
        "": percentile(numeric, 0.50),
        "Avg": sum(numeric) / len(numeric),
        "P10": percentile(numeric, 0.10),
        "P50": percentile(numeric, 0.50),
        "P95": percentile(numeric, 0.95),
        "P99": percentile(numeric, 0.99),
    }


def numbers_close(left: Any, right: float) -> bool:
    if not isinstance(left, int | float):
        return False
    return abs(float(left) - right) <= max(1e-9, abs(right) * 1e-9)


def group_summary_average(groups: list[list[Any]]) -> dict[str, float] | None:
    summaries = []
    for group in groups:
        summary = summarize_sample_values(group)
        if summary is None:
            return None
        summaries.append(summary)
    if not summaries:
        return None
    return {
        suffix: sum(summary[suffix] for summary in summaries) / len(summaries)
        for suffix in summaries[0]
    }


def sample_groups_for(metrics: dict[str, Any], sample_key: str) -> tuple[list[list[Any]], list[str]]:
    errors: list[str] = []
    groups_key = f"{sample_key}Groups"
    raw_groups = metrics.get(groups_key)
    if raw_groups is None:
        samples = metrics.get(sample_key)
        return ([samples] if isinstance(samples, list) else []), errors
    if not isinstance(raw_groups, list) or not raw_groups:
        return [], [f"metrics.{groups_key} must be a non-empty array when present"]
    groups: list[list[Any]] = []
    for group_index, group in enumerate(raw_groups):
        if not isinstance(group, list) or not group:
            errors.append(f"metrics.{groups_key}[{group_index}] must be a non-empty sample array")
            continue
        groups.append(group)
    samples = metrics.get(sample_key)
    if isinstance(samples, list):
        flattened = [value for group in groups for value in group]
        if len(flattened) != len(samples):
            errors.append(
                f"metrics.{groups_key} flattened length must match metrics.{sample_key} "
                f"(groups={len(flattened)} samples={len(samples)})"
            )
        else:
            for index, (left, right) in enumerate(zip(flattened, samples, strict=True)):
                if not isinstance(right, int | float) or not numbers_close(left, float(right)):
                    errors.append(
                        f"metrics.{groups_key} flattened sample {index} must match metrics.{sample_key}"
                    )
                    break
    return groups, errors


def check_sample_summary_consistency(
    metrics: dict[str, Any],
    row_label: str,
    mode: str,
    sample_key: str,
    metric_name: str,
) -> list[str]:
    groups, group_errors = sample_groups_for(metrics, sample_key)
    errors = [f"{row_label}: {error} for mode '{mode}'" for error in group_errors]
    if not groups:
        return errors
    summary = group_summary_average(groups)
    if summary is None:
        return errors
    for suffix, expected in summary.items():
        key = f"{metric_name}{suffix}"
        if not numbers_close(metrics.get(key), expected):
            errors.append(
                f"{row_label}: metrics.{key} must match {sample_key} summary for mode '{mode}' "
                f"(report={metrics.get(key)!r} expected={expected!r})"
            )
    return errors


def check_source_kernel_runtime_evidence(
    mode_result: dict[str, Any],
    manifest_row: dict[str, Any],
    row_label: str,
    mode: str,
) -> list[str]:
    browser_workload = manifest_row.get("browserWorkload")
    if not isinstance(browser_workload, dict):
        return []
    if browser_workload.get("computeProjection") not in {
        COMPUTE_PROJECTION_SOURCE_KERNEL,
        COMPUTE_PROJECTION_SOURCE_KERNEL_ORACLE,
    }:
        return []
    if mode_result.get("status") != "ok":
        return []

    errors: list[str] = []
    metrics = mode_result.get("metrics")
    if not isinstance(metrics, dict):
        return [f"{row_label}: metrics missing for source kernel mode '{mode}'"]

    for metric_key, workload_key in (
        ("dispatchWorkgroupsX", "dispatchX"),
        ("dispatchWorkgroupsY", "dispatchY"),
        ("dispatchWorkgroupsZ", "dispatchZ"),
        ("dispatchRepeat", "dispatchRepeat"),
        ("warmupDispatchCount", "warmupDispatchCount"),
    ):
        if metrics.get(metric_key) != browser_workload.get(workload_key):
            errors.append(
                f"{row_label}: metrics.{metric_key} drift for mode '{mode}' "
                f"(report={metrics.get(metric_key)!r} manifest={browser_workload.get(workload_key)!r})"
            )

    if metrics.get("kernelPath") != browser_workload.get("kernelPath"):
        errors.append(f"{row_label}: metrics.kernelPath drift for mode '{mode}'")
    if metrics.get("kernelSha256") != browser_workload.get("kernelSha256"):
        errors.append(f"{row_label}: metrics.kernelSha256 drift for mode '{mode}'")
    if metrics.get("commandsPath") != browser_workload.get("commandsPath"):
        errors.append(f"{row_label}: metrics.commandsPath drift for mode '{mode}'")
    if metrics.get("commandsSha256") != browser_workload.get("commandsSha256"):
        errors.append(f"{row_label}: metrics.commandsSha256 drift for mode '{mode}'")
    if metrics.get("bindGroupLayoutMode") != browser_workload.get("bindGroupLayoutMode"):
        errors.append(f"{row_label}: metrics.bindGroupLayoutMode drift for mode '{mode}'")
    if metrics.get("readbackBindingPolicy") != browser_workload.get("readbackBindingPolicy"):
        errors.append(f"{row_label}: metrics.readbackBindingPolicy drift for mode '{mode}'")

    iterations = metrics.get("iterations")
    if not isinstance(iterations, int) or iterations <= 0:
        errors.append(f"{row_label}: metrics.iterations must be positive for mode '{mode}'")
    elif iterations != 1:
        errors.append(
            f"{row_label}: metrics.iterations must be exactly one declared source operation "
            f"for mode '{mode}' (report={iterations!r})"
        )
    if metrics.get("sourceOperationIterations") != 1:
        errors.append(
            f"{row_label}: metrics.sourceOperationIterations must be 1 for mode '{mode}'"
        )
    if metrics.get("sourceOperationPolicy") != "declared-command-once-v1":
        errors.append(
            f"{row_label}: metrics.sourceOperationPolicy drift for mode '{mode}'"
        )
    if metrics.get("sourceKernelSampleResetPolicy") != "zero-fill-before-each-sample-v1":
        errors.append(
            f"{row_label}: metrics.sourceKernelSampleResetPolicy drift for mode '{mode}'"
        )
    source_kernel_submit_policy = metrics.get("sourceKernelSubmitPolicy")
    if source_kernel_submit_policy not in VALID_SOURCE_KERNEL_SUBMIT_POLICIES:
        errors.append(
            f"{row_label}: metrics.sourceKernelSubmitPolicy must be a known policy for mode '{mode}'"
        )
        source_kernel_submit_policy = "iteration-batch-v1"
    source_kernel_sample_count = metrics.get("sourceKernelSampleCount")
    if not isinstance(source_kernel_sample_count, int) or source_kernel_sample_count <= 0:
        errors.append(
            f"{row_label}: metrics.sourceKernelSampleCount must be positive for mode '{mode}'"
        )
        source_kernel_sample_count = 1
    source_kernel_warmup_sample_count = metrics.get("sourceKernelWarmupSampleCount")
    if not isinstance(source_kernel_warmup_sample_count, int) or source_kernel_warmup_sample_count < 0:
        errors.append(
            f"{row_label}: metrics.sourceKernelWarmupSampleCount must be non-negative for mode '{mode}'"
        )
        source_kernel_warmup_sample_count = 0
    if isinstance(iterations, int) and iterations > 0:
        expected_dispatches_per_sample = int(browser_workload["dispatchRepeat"])
        expected_submits_per_sample = 1
        if metrics.get("dispatchesPerSample") != expected_dispatches_per_sample:
            errors.append(
                f"{row_label}: metrics.dispatchesPerSample drift for mode '{mode}' "
                f"(report={metrics.get('dispatchesPerSample')!r} expected={expected_dispatches_per_sample})"
            )
        if metrics.get("submitsPerSample") != expected_submits_per_sample:
            errors.append(
                f"{row_label}: metrics.submitsPerSample drift for mode '{mode}' "
                f"(report={metrics.get('submitsPerSample')!r} expected={expected_submits_per_sample})"
            )
        expected_warmup_dispatches = expected_dispatches_per_sample * source_kernel_warmup_sample_count
        if metrics.get("sourceKernelWarmupDispatches") != expected_warmup_dispatches:
            errors.append(
                f"{row_label}: metrics.sourceKernelWarmupDispatches drift for mode '{mode}' "
                f"(report={metrics.get('sourceKernelWarmupDispatches')!r} expected={expected_warmup_dispatches})"
            )
        expected_warmup_submits = expected_submits_per_sample * source_kernel_warmup_sample_count
        if metrics.get("sourceKernelWarmupSubmits") != expected_warmup_submits:
            errors.append(
                f"{row_label}: metrics.sourceKernelWarmupSubmits drift for mode '{mode}' "
                f"(report={metrics.get('sourceKernelWarmupSubmits')!r} expected={expected_warmup_submits})"
            )
        order_balanced_sample_count = metrics.get("orderBalancedSampleCount")
        if not isinstance(order_balanced_sample_count, int) or order_balanced_sample_count <= 0:
            order_balanced_sample_count = 1
        expected_total_warmup_dispatches = (
            int(browser_workload["warmupDispatchCount"]) * order_balanced_sample_count
        ) + expected_warmup_dispatches
        if metrics.get("totalWarmupDispatches") != expected_total_warmup_dispatches:
            errors.append(
                f"{row_label}: metrics.totalWarmupDispatches drift for mode '{mode}' "
                f"(report={metrics.get('totalWarmupDispatches')!r} expected={expected_total_warmup_dispatches})"
            )
        expected_warmup_submit_count = 1 if int(browser_workload["warmupDispatchCount"]) > 0 else 0
        if metrics.get("warmupSubmitCount") not in {expected_warmup_submit_count, expected_warmup_submit_count * order_balanced_sample_count}:
            errors.append(
                f"{row_label}: metrics.warmupSubmitCount drift for mode '{mode}' "
                f"(report={metrics.get('warmupSubmitCount')!r} expected={expected_warmup_submit_count})"
            )
        expected_total_warmup_submits = (
            expected_warmup_submit_count * order_balanced_sample_count
        ) + expected_warmup_submits
        if metrics.get("totalWarmupSubmits") != expected_total_warmup_submits:
            errors.append(
                f"{row_label}: metrics.totalWarmupSubmits drift for mode '{mode}' "
                f"(report={metrics.get('totalWarmupSubmits')!r} expected={expected_total_warmup_submits})"
            )
        expected_total_dispatches = expected_dispatches_per_sample * source_kernel_sample_count
        if metrics.get("totalDispatches") != expected_total_dispatches:
            errors.append(
                f"{row_label}: metrics.totalDispatches drift for mode '{mode}' "
                f"(report={metrics.get('totalDispatches')!r} expected={expected_total_dispatches})"
            )
        expected_total_submits = expected_submits_per_sample * source_kernel_sample_count
        if metrics.get("totalSubmits") != expected_total_submits:
            errors.append(
                f"{row_label}: metrics.totalSubmits drift for mode '{mode}' "
                f"(report={metrics.get('totalSubmits')!r} expected={expected_total_submits})"
            )

    for metric_key in (
        "dispatchElapsedMs",
        "dispatchElapsedMsAvg",
        "dispatchElapsedMsP10",
        "dispatchElapsedMsP50",
        "dispatchElapsedMsP95",
        "dispatchElapsedMsP99",
        "encodeSubmitMs",
        "encodeSubmitMsAvg",
        "encodeSubmitMsP10",
        "encodeSubmitMsP50",
        "encodeSubmitMsP95",
        "encodeSubmitMsP99",
        "waitMs",
        "waitMsAvg",
        "waitMsP10",
        "waitMsP50",
        "waitMsP95",
        "waitMsP99",
        "usPerOp",
        "usPerOpAvg",
        "usPerOpP10",
        "usPerOpP50",
        "usPerOpP95",
        "usPerOpP99",
    ):
        if not is_positive_number(metrics.get(metric_key)):
            errors.append(f"{row_label}: metrics.{metric_key} must be positive for mode '{mode}'")
    for metric_key in (
        "dispatchElapsedMsSamples",
        "encodeSubmitMsSamples",
        "sourceKernelSampleResetMsSamples",
        "waitMsSamples",
        "usPerOpSamples",
    ):
        samples = metrics.get(metric_key)
        if not isinstance(samples, list) or len(samples) != source_kernel_sample_count:
            errors.append(
                f"{row_label}: metrics.{metric_key} must have sourceKernelSampleCount entries for mode '{mode}'"
            )
        else:
            for index, value in enumerate(samples):
                if not is_positive_number(value):
                    errors.append(
                        f"{row_label}: metrics.{metric_key}[{index}] must be positive for mode '{mode}'"
                    )
    errors.extend(
        check_sample_summary_consistency(
            metrics,
            row_label,
            mode,
            "dispatchElapsedMsSamples",
            "dispatchElapsedMs",
        )
    )
    errors.extend(
        check_sample_summary_consistency(
            metrics,
            row_label,
            mode,
            "encodeSubmitMsSamples",
            "encodeSubmitMs",
        )
    )
    errors.extend(
        check_sample_summary_consistency(
            metrics,
            row_label,
            mode,
            "waitMsSamples",
            "waitMs",
        )
    )
    errors.extend(
        check_sample_summary_consistency(
            metrics,
            row_label,
            mode,
            "usPerOpSamples",
            "usPerOp",
        )
    )
    if metrics.get("sourceKernelTimingPolicy") != "batched_source_kernel_samples_v1":
        errors.append(
            f"{row_label}: metrics.sourceKernelTimingPolicy must be batched_source_kernel_samples_v1 for mode '{mode}'"
        )
    for metric_key in (
        "createBindGroupLayoutMs",
        "createPipelineLayoutMs",
        "submitReadbackMs",
        "mapReadMs",
    ):
        if not is_nonnegative_number(metrics.get(metric_key)):
            errors.append(f"{row_label}: metrics.{metric_key} must be non-negative for mode '{mode}'")

    storage_bindings = browser_workload.get("storageBindings")
    if not isinstance(storage_bindings, list) or not storage_bindings:
        errors.append(f"{row_label}: manifest storageBindings missing for source kernel")
        return errors

    expected_storage_bytes = sum(int(binding["bufferSize"]) for binding in storage_bindings)
    expected_min_binding_size_bytes = sum(
        int(binding["minBindingSize"]) for binding in storage_bindings
    )
    expected_layout_entries = sorted(
        [
            {
                "group": binding["group"],
                "binding": binding["binding"],
                "bufferBindingType": binding["bufferBindingType"],
                "minBindingSize": binding["minBindingSize"],
            }
            for binding in storage_bindings
        ],
        key=lambda entry: (entry["group"], entry["binding"]),
    )
    if metrics.get("storageBindingCount") != len(storage_bindings):
        errors.append(f"{row_label}: metrics.storageBindingCount drift for mode '{mode}'")
    if metrics.get("storageBufferBytes") != expected_storage_bytes:
        errors.append(f"{row_label}: metrics.storageBufferBytes drift for mode '{mode}'")
    if metrics.get("bindGroupLayoutEntryCount") != len(storage_bindings):
        errors.append(f"{row_label}: metrics.bindGroupLayoutEntryCount drift for mode '{mode}'")
    if metrics.get("minBindingSizeBytes") != expected_min_binding_size_bytes:
        errors.append(f"{row_label}: metrics.minBindingSizeBytes drift for mode '{mode}'")
    if metrics.get("bindGroupLayoutEntries") != expected_layout_entries:
        errors.append(f"{row_label}: metrics.bindGroupLayoutEntries drift for mode '{mode}'")
    if metrics.get("storageBufferUsage") != SOURCE_KERNEL_STORAGE_BUFFER_USAGE:
        errors.append(
            f"{row_label}: metrics.storageBufferUsage must be {SOURCE_KERNEL_STORAGE_BUFFER_USAGE!r} "
            f"for mode '{mode}'"
        )

    writable_bindings = [
        binding
        for binding in sorted(storage_bindings, key=lambda item: (item["group"], item["binding"]))
        if binding["bufferBindingType"] == "storage"
    ]
    if not writable_bindings:
        errors.append(f"{row_label}: manifest storageBindings missing writable storage binding")
        return errors
    readback_binding = writable_bindings[0]
    if metrics.get("readbackBindingGroup") != readback_binding.get("group"):
        errors.append(f"{row_label}: metrics.readbackBindingGroup drift for mode '{mode}'")
    if metrics.get("readbackBinding") != readback_binding.get("binding"):
        errors.append(f"{row_label}: metrics.readbackBinding drift for mode '{mode}'")
    if metrics.get("readbackBytes") != readback_binding.get("bufferSize"):
        errors.append(f"{row_label}: metrics.readbackBytes drift for mode '{mode}'")
    if not is_nonnegative_int(metrics.get("readbackChecksum")):
        errors.append(f"{row_label}: metrics.readbackChecksum must be a non-negative integer for mode '{mode}'")
    if not is_hash_hex(metrics.get("readbackSha256")):
        errors.append(f"{row_label}: metrics.readbackSha256 must be SHA-256 hex for mode '{mode}'")

    sample = metrics.get("readbackSampleBytes")
    if not isinstance(sample, list) or not sample:
        errors.append(f"{row_label}: metrics.readbackSampleBytes must be a non-empty array for mode '{mode}'")
    else:
        expected_sample_len = min(SOURCE_KERNEL_READBACK_SAMPLE_BYTES, int(readback_binding["bufferSize"]))
        if len(sample) != expected_sample_len:
            errors.append(
                f"{row_label}: metrics.readbackSampleBytes length drift for mode '{mode}' "
                f"(report={len(sample)} expected={expected_sample_len})"
            )
        for index, value in enumerate(sample):
            if not isinstance(value, int) or value < 0 or value > 255:
                errors.append(
                    f"{row_label}: metrics.readbackSampleBytes[{index}] must be a byte for mode '{mode}'"
                )

    if browser_workload.get("computeProjection") != COMPUTE_PROJECTION_SOURCE_KERNEL_ORACLE:
        return errors

    output_oracle = browser_workload.get("outputOracle")
    if not isinstance(output_oracle, dict):
        errors.append(f"{row_label}: manifest outputOracle missing for source kernel")
        return errors
    expected_oracle_metrics = {
        "outputOracleSchemaVersion": output_oracle["schemaVersion"],
        "outputOracleKind": output_oracle["kind"],
        "outputOracleInitialization": output_oracle["initialization"],
        "outputOracleBindingGroup": output_oracle["bindingGroup"],
        "outputOracleBinding": output_oracle["binding"],
        "outputOracleDispatchCount": output_oracle["dispatchCount"],
        "outputOracleExpectedSha256": output_oracle["expectedSha256"],
        "outputOracleReferenceId": output_oracle["referenceId"],
    }
    for metric_key, expected_value in expected_oracle_metrics.items():
        if metrics.get(metric_key) != expected_value:
            errors.append(
                f"{row_label}: metrics.{metric_key} drift for mode '{mode}'"
            )
    if metrics.get("outputOracleActualSha256") != output_oracle["expectedSha256"]:
        errors.append(
            f"{row_label}: output oracle SHA-256 mismatch for mode '{mode}'"
        )
    if metrics.get("outputOracleMatched") is not True:
        errors.append(f"{row_label}: output oracle did not match for mode '{mode}'")
    for metric_key in (
        "outputOracleResetMs",
        "outputOracleDispatchMs",
        "outputOracleReadbackMs",
    ):
        if not is_nonnegative_number(metrics.get(metric_key)):
            errors.append(
                f"{row_label}: metrics.{metric_key} must be non-negative for mode '{mode}'"
            )
    oracle_sample = metrics.get("outputOracleSampleBytes")
    if not isinstance(oracle_sample, list) or len(oracle_sample) != SOURCE_KERNEL_READBACK_SAMPLE_BYTES:
        errors.append(
            f"{row_label}: metrics.outputOracleSampleBytes must contain "
            f"{SOURCE_KERNEL_READBACK_SAMPLE_BYTES} bytes for mode '{mode}'"
        )
    elif any(not isinstance(value, int) or value < 0 or value > 255 for value in oracle_sample):
        errors.append(
            f"{row_label}: metrics.outputOracleSampleBytes must contain bytes for mode '{mode}'"
        )

    return errors


def check_source_kernel_cross_runtime_parity(
    report_row: dict[str, Any],
    manifest_row: dict[str, Any],
    row_label: str,
) -> list[str]:
    browser_workload = manifest_row.get("browserWorkload")
    if not isinstance(browser_workload, dict):
        return []
    if browser_workload.get("computeProjection") not in {
        COMPUTE_PROJECTION_SOURCE_KERNEL,
        COMPUTE_PROJECTION_SOURCE_KERNEL_ORACLE,
    }:
        return []
    runtimes = report_row.get("runtimes")
    if not isinstance(runtimes, dict):
        return []
    hashes: dict[str, str] = {}
    for mode in ("dawn", "doe"):
        mode_result = runtimes.get(mode)
        if not isinstance(mode_result, dict) or mode_result.get("status") != "ok":
            return []
        metrics = mode_result.get("metrics")
        if not isinstance(metrics, dict) or not is_hash_hex(metrics.get("readbackSha256")):
            return []
        hashes[mode] = metrics["readbackSha256"]
    if hashes["dawn"] != hashes["doe"]:
        return [
            f"{row_label}: timed output SHA-256 differs across Dawn and Doe "
            f"(dawn={hashes['dawn']} doe={hashes['doe']})"
        ]
    return []


def check_render_runtime_evidence(
    mode_result: dict[str, Any],
    manifest_row: dict[str, Any],
    row_label: str,
    mode: str,
) -> list[str]:
    if manifest_row.get("domain") != "render":
        return []
    if mode_result.get("status") != "ok":
        return []
    errors: list[str] = []
    browser_workload = manifest_row.get("browserWorkload")
    if not isinstance(browser_workload, dict):
        return [f"{row_label}: manifest browserWorkload missing for render row"]
    oracle = browser_workload.get("renderOutputOracle")
    if not isinstance(oracle, dict):
        return [f"{row_label}: manifest renderOutputOracle missing for render row"]
    metrics = mode_result.get("metrics")
    if not isinstance(metrics, dict):
        return [f"{row_label}: metrics missing for render mode '{mode}'"]

    expected_metrics = {
        "viewport": oracle["rect"],
        "rasterOracle": oracle["kind"],
        "rasterReferenceId": oracle["referenceId"],
        "rasterByteLength": oracle["bytesPerRow"] * oracle["height"],
        "expectedRasterSha256": oracle["expectedSha256"],
        "computedExpectedRasterSha256": oracle["expectedSha256"],
        "actualRasterSha256": oracle["expectedSha256"],
        "rasterMismatchCount": 0,
        "firstRasterMismatchOffset": -1,
        "pass": True,
    }
    for metric_key, expected_value in expected_metrics.items():
        if metrics.get(metric_key) != expected_value:
            errors.append(f"{row_label}: metrics.{metric_key} drift for mode '{mode}'")
    for metric_key in (
        "createRenderTargetMs",
        "shaderModuleMs",
        "renderPipelineMs",
        "createViewMs",
        "submitReadbackMs",
        "mapReadMs",
        "destroyMs",
        "renderMs",
        "oracleValidationMs",
    ):
        if not is_nonnegative_number(metrics.get(metric_key)):
            errors.append(
                f"{row_label}: metrics.{metric_key} must be non-negative for mode '{mode}'"
            )
    return errors


def check_render_cross_runtime_parity(
    report_row: dict[str, Any],
    manifest_row: dict[str, Any],
    row_label: str,
) -> list[str]:
    if manifest_row.get("domain") != "render":
        return []
    runtimes = report_row.get("runtimes")
    if not isinstance(runtimes, dict):
        return []
    hashes: dict[str, str] = {}
    for mode in ("dawn", "doe"):
        mode_result = runtimes.get(mode)
        if not isinstance(mode_result, dict) or mode_result.get("status") != "ok":
            return []
        metrics = mode_result.get("metrics")
        if not isinstance(metrics, dict) or not is_hash_hex(metrics.get("actualRasterSha256")):
            return []
        hashes[mode] = metrics["actualRasterSha256"]
    if hashes["dawn"] != hashes["doe"]:
        return [
            f"{row_label}: full-raster SHA-256 differs across Dawn and Doe "
            f"(dawn={hashes['dawn']} doe={hashes['doe']})"
        ]
    return []


def check_indirect_runtime_evidence(
    mode_result: dict[str, Any],
    manifest_row: dict[str, Any],
    row_label: str,
    mode: str,
) -> list[str]:
    browser_workload = manifest_row.get("browserWorkload")
    if not isinstance(browser_workload, dict):
        return []
    if (
        browser_workload.get("computeProjection")
        != COMPUTE_PROJECTION_INDIRECT_DISPATCH
    ):
        return []
    if mode_result.get("status") != "ok":
        return []

    errors: list[str] = []
    metrics = mode_result.get("metrics")
    if not isinstance(metrics, dict):
        return [f"{row_label}: metrics missing for indirect dispatch mode '{mode}'"]

    if metrics.get("computeProjection") != COMPUTE_PROJECTION_INDIRECT_DISPATCH:
        errors.append(f"{row_label}: metrics.computeProjection drift for mode '{mode}'")
    if metrics.get("dispatchKind") != "indirect":
        errors.append(f"{row_label}: metrics.dispatchKind must be indirect for mode '{mode}'")
    if metrics.get("commandsPath") != browser_workload.get("commandsPath"):
        errors.append(f"{row_label}: metrics.commandsPath drift for mode '{mode}'")
    if metrics.get("commandsSha256") != browser_workload.get("commandsSha256"):
        errors.append(f"{row_label}: metrics.commandsSha256 drift for mode '{mode}'")

    indirect_args = browser_workload.get("indirectDispatchArgs")
    if not isinstance(indirect_args, list) or not indirect_args:
        errors.append(f"{row_label}: manifest indirectDispatchArgs missing")
        return errors
    if metrics.get("indirectDispatchArgs") != indirect_args:
        errors.append(f"{row_label}: metrics.indirectDispatchArgs drift for mode '{mode}'")
    if metrics.get("indirectDispatchArgBufferBytes") != (
        len(indirect_args) * INDIRECT_DISPATCH_ARGUMENT_BYTES
    ):
        errors.append(
            f"{row_label}: metrics.indirectDispatchArgBufferBytes drift for mode '{mode}'"
        )

    iterations = metrics.get("iterations")
    if not isinstance(iterations, int) or iterations <= 0:
        errors.append(f"{row_label}: metrics.iterations must be positive for mode '{mode}'")
        return errors

    order_balanced_sample_count = metrics.get("orderBalancedSampleCount")
    if (
        not isinstance(order_balanced_sample_count, int)
        or order_balanced_sample_count <= 0
    ):
        order_balanced_sample_count = 1
    dispatches_per_submit = len(indirect_args)
    if metrics.get("dispatchesPerSubmit") != dispatches_per_submit:
        errors.append(f"{row_label}: metrics.dispatchesPerSubmit drift for mode '{mode}'")
    expected_total_submits = iterations * order_balanced_sample_count
    if metrics.get("totalSubmits") != expected_total_submits:
        errors.append(f"{row_label}: metrics.totalSubmits drift for mode '{mode}'")
    expected_total_dispatches = expected_total_submits * dispatches_per_submit
    if metrics.get("totalDispatches") != expected_total_dispatches:
        errors.append(f"{row_label}: metrics.totalDispatches drift for mode '{mode}'")
    errors.extend(check_component_dispatch_timing_metrics(metrics, row_label, mode))

    warmup_submit_count = metrics.get("warmupSubmitCount")
    if not isinstance(warmup_submit_count, int) or warmup_submit_count < 0:
        errors.append(
            f"{row_label}: metrics.warmupSubmitCount must be non-negative for mode '{mode}'"
        )
    elif metrics.get("totalWarmupDispatches") != (
        warmup_submit_count * dispatches_per_submit * order_balanced_sample_count
    ):
        errors.append(f"{row_label}: metrics.totalWarmupDispatches drift for mode '{mode}'")

    return errors


def check_direct_runtime_evidence(
    mode_result: dict[str, Any],
    manifest_row: dict[str, Any],
    row_label: str,
    mode: str,
) -> list[str]:
    browser_workload = manifest_row.get("browserWorkload")
    if not isinstance(browser_workload, dict):
        return []
    if browser_workload.get("computeProjection") != COMPUTE_PROJECTION_DIRECT_DISPATCH:
        return []
    if mode_result.get("status") != "ok":
        return []

    errors: list[str] = []
    metrics = mode_result.get("metrics")
    if not isinstance(metrics, dict):
        return [f"{row_label}: metrics missing for direct dispatch mode '{mode}'"]

    if metrics.get("computeProjection") != COMPUTE_PROJECTION_DIRECT_DISPATCH:
        errors.append(f"{row_label}: metrics.computeProjection drift for mode '{mode}'")
    if metrics.get("dispatchKind") != "direct":
        errors.append(f"{row_label}: metrics.dispatchKind must be direct for mode '{mode}'")
    if metrics.get("commandsPath") != browser_workload.get("commandsPath"):
        errors.append(f"{row_label}: metrics.commandsPath drift for mode '{mode}'")
    if metrics.get("commandsSha256") != browser_workload.get("commandsSha256"):
        errors.append(f"{row_label}: metrics.commandsSha256 drift for mode '{mode}'")

    direct_args = browser_workload.get("directDispatchArgs")
    if not isinstance(direct_args, list) or not direct_args:
        errors.append(f"{row_label}: manifest directDispatchArgs missing")
        return errors
    if metrics.get("directDispatchArgs") != direct_args:
        errors.append(f"{row_label}: metrics.directDispatchArgs drift for mode '{mode}'")

    iterations = metrics.get("iterations")
    if not isinstance(iterations, int) or iterations <= 0:
        errors.append(f"{row_label}: metrics.iterations must be positive for mode '{mode}'")
        return errors

    order_balanced_sample_count = metrics.get("orderBalancedSampleCount")
    if (
        not isinstance(order_balanced_sample_count, int)
        or order_balanced_sample_count <= 0
    ):
        order_balanced_sample_count = 1
    dispatches_per_submit = len(direct_args)
    if metrics.get("dispatchesPerSubmit") != dispatches_per_submit:
        errors.append(f"{row_label}: metrics.dispatchesPerSubmit drift for mode '{mode}'")
    expected_total_submits = iterations * order_balanced_sample_count
    if metrics.get("totalSubmits") != expected_total_submits:
        errors.append(f"{row_label}: metrics.totalSubmits drift for mode '{mode}'")
    expected_total_dispatches = expected_total_submits * dispatches_per_submit
    if metrics.get("totalDispatches") != expected_total_dispatches:
        errors.append(f"{row_label}: metrics.totalDispatches drift for mode '{mode}'")
    errors.extend(check_component_dispatch_timing_metrics(metrics, row_label, mode))

    warmup_submit_count = metrics.get("warmupSubmitCount")
    if not isinstance(warmup_submit_count, int) or warmup_submit_count < 0:
        errors.append(
            f"{row_label}: metrics.warmupSubmitCount must be non-negative for mode '{mode}'"
        )
    elif metrics.get("totalWarmupDispatches") != (
        warmup_submit_count * dispatches_per_submit * order_balanced_sample_count
    ):
        errors.append(f"{row_label}: metrics.totalWarmupDispatches drift for mode '{mode}'")

    return errors


def check_runtime_selection(
    runtime_selection: Any,
    row_label: str,
    mode: str,
) -> list[str]:
    errors: list[str] = []
    if not isinstance(runtime_selection, dict):
        return [f"{row_label}: missing runtimeSelection object"]

    selected_runtime = runtime_selection.get("selectedRuntime")
    if runtime_selection.get("selectionMode") != mode:
        errors.append(f"{row_label}: runtimeSelection.selectionMode must be {mode}")
    if mode == "auto":
        if selected_runtime not in VALID_SELECTED_RUNTIMES:
            errors.append(f"{row_label}: runtimeSelection.selectedRuntime must be dawn or doe")
        if runtime_selection.get("forcedMode") is not None:
            errors.append(f"{row_label}: runtimeSelection.forcedMode must be null for auto")
        fallback_applied = runtime_selection.get("fallbackApplied")
        fallback_reason = runtime_selection.get("fallbackReasonCode")
        if not isinstance(fallback_applied, bool):
            errors.append(f"{row_label}: runtimeSelection.fallbackApplied must be bool for auto")
        elif fallback_applied and (
            not isinstance(fallback_reason, str) or not fallback_reason.strip()
        ):
            errors.append(f"{row_label}: runtimeSelection.fallbackReasonCode must be non-empty for auto fallback")
        elif not fallback_applied and fallback_reason != "":
            errors.append(f"{row_label}: runtimeSelection.fallbackReasonCode must be empty without fallback")
    else:
        if selected_runtime != mode:
            errors.append(f"{row_label}: runtimeSelection.selectedRuntime must be {mode}")
        if runtime_selection.get("forcedMode") != mode:
            errors.append(f"{row_label}: runtimeSelection.forcedMode must be {mode}")
        if runtime_selection.get("fallbackApplied") is not False:
            errors.append(f"{row_label}: runtimeSelection.fallbackApplied must be false")
        if runtime_selection.get("fallbackReasonCode") != "":
            errors.append(f"{row_label}: runtimeSelection.fallbackReasonCode must be empty")

    if runtime_selection.get("hiddenFallbackAllowed") is not False:
        errors.append(f"{row_label}: runtimeSelection.hiddenFallbackAllowed must be false")
    profile = runtime_selection.get("profile")
    if not isinstance(profile, dict):
        errors.append(f"{row_label}: runtimeSelection.profile missing")
    else:
        for field in ("vendor", "api", "deviceFamily", "driver"):
            if not isinstance(profile.get(field), str) or not profile[field].strip():
                errors.append(f"{row_label}: runtimeSelection.profile.{field} missing")
    adapter_denylist = runtime_selection.get("adapterDenylist")
    if adapter_denylist is not None:
        if not isinstance(adapter_denylist, dict):
            errors.append(f"{row_label}: runtimeSelection.adapterDenylist must be object")
        else:
            if not isinstance(adapter_denylist.get("matched"), bool):
                errors.append(f"{row_label}: runtimeSelection.adapterDenylist.matched must be bool")
            for field in ("reasonCode", "profileId", "vendor", "api", "deviceFamily", "driverPattern"):
                if not isinstance(adapter_denylist.get(field), str):
                    errors.append(f"{row_label}: runtimeSelection.adapterDenylist.{field} must be string")
            if runtime_selection.get("fallbackReasonCode") == "profile_denylisted":
                if adapter_denylist.get("matched") is not True:
                    errors.append(
                        f"{row_label}: runtimeSelection.adapterDenylist.matched must be true for profile_denylisted"
                    )
                if adapter_denylist.get("reasonCode") != "profile_denylisted":
                    errors.append(
                        f"{row_label}: runtimeSelection.adapterDenylist.reasonCode must be profile_denylisted"
                    )
    elif runtime_selection.get("fallbackReasonCode") == "profile_denylisted":
        errors.append(f"{row_label}: runtimeSelection.adapterDenylist missing for profile_denylisted")
    if not isinstance(runtime_selection.get("selectorVersion"), str) or not runtime_selection["selectorVersion"].strip():
        errors.append(f"{row_label}: runtimeSelection.selectorVersion missing")

    artifact_identity = runtime_selection.get("artifactIdentity")
    if not isinstance(artifact_identity, dict):
        errors.append(f"{row_label}: runtimeSelection.artifactIdentity missing")
        return errors
    if not isinstance(artifact_identity.get("browserExecutablePath"), str) or not artifact_identity["browserExecutablePath"].strip():
        errors.append(f"{row_label}: artifactIdentity.browserExecutablePath missing")
    if not is_hash_hex(artifact_identity.get("browserExecutableSha256")):
        errors.append(f"{row_label}: artifactIdentity.browserExecutableSha256 must be sha256 hex")
    if not isinstance(artifact_identity.get("dawnRuntimePath"), str) or not artifact_identity["dawnRuntimePath"].strip():
        errors.append(f"{row_label}: artifactIdentity.dawnRuntimePath missing")
    if not is_hash_hex(artifact_identity.get("dawnRuntimeSha256")):
        errors.append(f"{row_label}: artifactIdentity.dawnRuntimeSha256 must be sha256 hex")
    if selected_runtime == "doe":
        if not isinstance(artifact_identity.get("doeLibPath"), str) or not artifact_identity["doeLibPath"].strip():
            errors.append(f"{row_label}: artifactIdentity.doeLibPath missing for doe mode")
        if not is_hash_hex(artifact_identity.get("doeLibSha256")):
            errors.append(f"{row_label}: artifactIdentity.doeLibSha256 must be sha256 hex for doe mode")
    return errors


def check_adapter_identity(runtime_probe: Any, row_label: str) -> list[str]:
    errors: list[str] = []
    if not isinstance(runtime_probe, dict):
        return [f"{row_label}: runtimeProbe missing"]
    if runtime_probe.get("adapterAvailable") is not True:
        return errors
    adapter_identity = runtime_probe.get("adapterIdentity")
    if not isinstance(adapter_identity, dict):
        return [f"{row_label}: adapterIdentity missing"]
    if not is_hash_hex(adapter_identity.get("adapterInfoSha256")):
        errors.append(f"{row_label}: adapterIdentity.adapterInfoSha256 must be sha256 hex")
    feature_count = adapter_identity.get("featureCount")
    if not isinstance(feature_count, int) or feature_count < 0:
        errors.append(f"{row_label}: adapterIdentity.featureCount must be non-negative integer")
    return errors


def check_active_runtime_proof_v2(
    proof: dict[str, Any],
    runtime_evidence: dict[str, Any],
    runtime_probe: Any,
    row_label: str,
    selected_runtime: str,
) -> list[str]:
    errors: list[str] = []
    if proof.get("providerIdentitySource") != "runtimeSelector":
        errors.append(
            f"{row_label}: activeRuntimeProof.providerIdentitySource must be runtimeSelector"
        )
    if proof.get("hardwareIdentitySource") != "wgpuAdapterGetInfo":
        errors.append(
            f"{row_label}: activeRuntimeProof.hardwareIdentitySource must be wgpuAdapterGetInfo"
        )
    if proof.get("selectedRuntime") != selected_runtime:
        errors.append(f"{row_label}: activeRuntimeProof.selectedRuntime mismatch")

    runtime_selection = runtime_evidence.get("runtimeSelection")
    if not isinstance(runtime_selection, dict):
        runtime_selection = {}
        errors.append(f"{row_label}: runtimeEvidence.runtimeSelection must be an object")
    artifact_identity = runtime_selection.get("artifactIdentity")
    if not isinstance(artifact_identity, dict):
        artifact_identity = {}
    artifact_hash_field = (
        "doeLibSha256" if selected_runtime == "doe" else "dawnRuntimeSha256"
    )
    expected_provider = {
        "selectionMode": runtime_selection.get("selectionMode"),
        "selectedRuntime": runtime_selection.get("selectedRuntime"),
        "forcedMode": runtime_selection.get("forcedMode"),
        "fallbackApplied": runtime_selection.get("fallbackApplied"),
        "hiddenFallbackAllowed": runtime_selection.get("hiddenFallbackAllowed"),
        "runtimeArtifactSha256": artifact_identity.get(artifact_hash_field),
        "launchArgsHash": runtime_selection.get("launchArgsHash"),
    }
    provider = proof.get("provider")
    if provider != expected_provider:
        errors.append(f"{row_label}: activeRuntimeProof.provider drift")
        provider = expected_provider

    adapter_info = (
        runtime_probe.get("adapterInfo")
        if isinstance(runtime_probe, dict)
        else None
    )
    if not isinstance(adapter_info, dict):
        adapter_info = {}
        errors.append(f"{row_label}: runtimeProbe.adapterInfo must be an object")
    expected_hardware = {
        field: adapter_info.get(field) if isinstance(adapter_info.get(field), str) else ""
        for field in ("vendor", "architecture", "device", "description")
    }
    hardware = proof.get("hardware")
    if hardware != expected_hardware:
        errors.append(f"{row_label}: activeRuntimeProof.hardware drift")
        hardware = expected_hardware

    expected = {
        "provider": selected_runtime,
        "fallbackApplied": False,
        "hiddenFallbackAllowed": False,
        "hardwareVendorMustBeNonEmpty": True,
        "hardwareArchitectureMustBeNonEmpty": True,
    }
    if proof.get("expected") != expected:
        errors.append(f"{row_label}: activeRuntimeProof.expected drift")
    recomputed_match = (
        provider.get("selectionMode") == selected_runtime
        and provider.get("selectedRuntime") == selected_runtime
        and provider.get("forcedMode") == selected_runtime
        and provider.get("fallbackApplied") is False
        and provider.get("hiddenFallbackAllowed") is False
        and is_hash_hex(provider.get("runtimeArtifactSha256"))
        and is_hash_hex(provider.get("launchArgsHash"))
        and bool(hardware.get("vendor"))
        and bool(hardware.get("architecture"))
    )
    if proof.get("matched") is not recomputed_match:
        errors.append(f"{row_label}: activeRuntimeProof.matched drift")
    if not recomputed_match:
        errors.append(
            f"{row_label}: active runtime does not match requested {selected_runtime} runtime"
        )
    return errors


def check_active_runtime_proof(
    runtime_evidence: Any,
    runtime_probe: Any,
    row_label: str,
    selected_runtime: str,
    report_platform: str,
) -> list[str]:
    errors: list[str] = []
    if not isinstance(runtime_evidence, dict):
        return [f"{row_label}: runtimeEvidence missing for active runtime proof"]
    proof = runtime_evidence.get("activeRuntimeProof")
    if not isinstance(proof, dict):
        return [f"{row_label}: activeRuntimeProof missing"]
    if proof.get("schemaVersion") == 2:
        return check_active_runtime_proof_v2(
            proof,
            runtime_evidence,
            runtime_probe,
            row_label,
            selected_runtime,
        )
    if proof.get("schemaVersion") != 1:
        errors.append(f"{row_label}: activeRuntimeProof.schemaVersion must be 1")
    if proof.get("identitySource") != "wgpuAdapterGetInfo":
        errors.append(
            f"{row_label}: activeRuntimeProof.identitySource must be wgpuAdapterGetInfo"
        )
    if proof.get("selectedRuntime") != selected_runtime:
        errors.append(f"{row_label}: activeRuntimeProof.selectedRuntime mismatch")

    adapter_info = (
        runtime_probe.get("adapterInfo")
        if isinstance(runtime_probe, dict)
        else None
    )
    if not isinstance(adapter_info, dict):
        adapter_info = {}
        errors.append(f"{row_label}: runtimeProbe.adapterInfo must be an object")
    expected_observed = {
        field: adapter_info.get(field) if isinstance(adapter_info.get(field), str) else ""
        for field in ("vendor", "architecture", "device", "description")
    }
    observed = proof.get("observed")
    if observed != expected_observed:
        errors.append(f"{row_label}: activeRuntimeProof.observed drift")
        observed = expected_observed

    expected = proof.get("expected")
    if selected_runtime == "doe":
        expected_architecture_by_platform = {
            "darwin": "metal",
            "linux": "vulkan",
            "win32": "d3d12",
        }
        platform_architecture = expected_architecture_by_platform.get(report_platform)
        if not isinstance(expected, dict):
            errors.append(f"{row_label}: activeRuntimeProof.expected must be an object")
            expected = {}
        expected_architecture = expected.get("architecture")
        if expected.get("vendor") != "Doe":
            errors.append(f"{row_label}: activeRuntimeProof expected Doe vendor")
        if (
            platform_architecture is not None
            and expected_architecture != platform_architecture
        ):
            errors.append(
                f"{row_label}: activeRuntimeProof expected Doe architecture "
                f"must be {platform_architecture} on {report_platform}"
            )
        recomputed_match = (
            platform_architecture is not None
            and observed.get("vendor") == "Doe"
            and observed.get("architecture") == platform_architecture
        )
    else:
        expected_dawn = {
            "vendorMustNotEqual": "Doe",
            "vendorMustBeNonEmpty": True,
        }
        if expected != expected_dawn:
            errors.append(f"{row_label}: activeRuntimeProof Dawn expectation drift")
        recomputed_match = bool(observed.get("vendor")) and observed.get("vendor") != "Doe"

    if proof.get("matched") is not recomputed_match:
        errors.append(f"{row_label}: activeRuntimeProof.matched drift")
    if not recomputed_match:
        errors.append(
            f"{row_label}: active runtime does not match requested {selected_runtime} runtime"
        )
    return errors


def check_shader_compiler_identity(payload: Any, row_label: str, mode: str) -> list[str]:
    errors: list[str] = []
    if not isinstance(payload, dict):
        return [f"{row_label}: shaderCompilerIdentity missing"]
    expected_surface = (
        "doe_runtime_embedded_shader_compiler"
        if mode == "doe"
        else "dawn_runtime_embedded_shader_compiler"
    )
    if payload.get("compilerSurface") != expected_surface:
        errors.append(f"{row_label}: shaderCompilerIdentity.compilerSurface must be {expected_surface}")
    if payload.get("identitySource") != "runtime_artifact_identity":
        errors.append(f"{row_label}: shaderCompilerIdentity.identitySource must be runtime_artifact_identity")
    if not isinstance(payload.get("compilerArtifactPath"), str) or not payload["compilerArtifactPath"].strip():
        errors.append(f"{row_label}: shaderCompilerIdentity.compilerArtifactPath missing")
    if not is_hash_hex(payload.get("compilerArtifactSha256")):
        errors.append(f"{row_label}: shaderCompilerIdentity.compilerArtifactSha256 must be sha256 hex")
    return errors


def check_trace_hash_fields(payload: Any, row_label: str) -> list[str]:
    errors: list[str] = []
    if not isinstance(payload, dict):
        return [f"{row_label}: trace row missing"]
    if not is_hash_hex(payload.get("hash")):
        errors.append(f"{row_label}: hash must be sha256 hex")
    previous_hash = payload.get("previousHash")
    if not is_hash_hex(previous_hash):
        errors.append(f"{row_label}: previousHash must be sha256 hex")
    return errors


def check_workload_identity(payload: Any, manifest: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if not isinstance(payload, dict):
        return ["report workloadIdentity missing"]
    if payload.get("kind") != "browser_layered_superset":
        errors.append("report workloadIdentity.kind must be browser_layered_superset")
    if payload.get("sourceWorkloadsSha256") != manifest["sourceWorkloadsSha256"]:
        errors.append("report workloadIdentity.sourceWorkloadsSha256 mismatch")
    if payload.get("projectionContractHash") != manifest["projectionContractHash"]:
        errors.append("report workloadIdentity.projectionContractHash mismatch")
    if not is_hash_hex(payload.get("workflowManifestSha256")):
        errors.append("report workloadIdentity.workflowManifestSha256 must be sha256 hex")
    return errors


def check_report_methodology(payload: Any, mode_schedule: str) -> list[str]:
    if not isinstance(payload, dict):
        return ["report missing methodology object"]
    errors: list[str] = []
    methodology_schedule = payload.get("modeSchedule", "grouped")
    if methodology_schedule != mode_schedule:
        errors.append(
            "report methodology.modeSchedule mismatch: "
            f"methodology={methodology_schedule} topLevel={mode_schedule}"
        )
    mode_schedule_repetitions = payload.get("modeScheduleRepetitions", 1)
    if (
        not isinstance(mode_schedule_repetitions, int)
        or mode_schedule_repetitions <= 0
    ):
        errors.append("report methodology.modeScheduleRepetitions must be a positive integer")
    elif mode_schedule == "grouped" and mode_schedule_repetitions != 1:
        errors.append(
            "report methodology.modeScheduleRepetitions greater than 1 requires paired mode scheduling"
        )
    source_kernel_samples = payload.get("sourceKernelSamples")
    if not isinstance(source_kernel_samples, int) or source_kernel_samples <= 0:
        errors.append("report methodology.sourceKernelSamples must be a positive integer")
    source_kernel_warmup_samples = payload.get("sourceKernelWarmupSamples")
    if not isinstance(source_kernel_warmup_samples, int) or source_kernel_warmup_samples < 0:
        errors.append("report methodology.sourceKernelWarmupSamples must be a non-negative integer")
    source_kernel_schedule_slices = payload.get("sourceKernelScheduleSlices", 1)
    if not isinstance(source_kernel_schedule_slices, int) or source_kernel_schedule_slices <= 0:
        errors.append("report methodology.sourceKernelScheduleSlices must be a positive integer")
    elif (
        isinstance(source_kernel_samples, int)
        and source_kernel_samples > 0
        and source_kernel_schedule_slices > source_kernel_samples
    ):
        errors.append(
            "report methodology.sourceKernelScheduleSlices cannot exceed sourceKernelSamples"
        )
    source_kernel_schedule_slice_min_dispatch_repeat = payload.get(
        "sourceKernelScheduleSliceMinDispatchRepeat", 1
    )
    if (
        not isinstance(source_kernel_schedule_slice_min_dispatch_repeat, int)
        or source_kernel_schedule_slice_min_dispatch_repeat <= 0
    ):
        errors.append(
            "report methodology.sourceKernelScheduleSliceMinDispatchRepeat "
            "must be a positive integer"
        )
    source_kernel_submit_policy = payload.get("sourceKernelSubmitPolicy")
    if source_kernel_submit_policy not in VALID_SOURCE_KERNEL_SUBMIT_POLICIES:
        errors.append("report methodology.sourceKernelSubmitPolicy must be a known policy")
    adapter_request = payload.get("adapterRequest")
    if not isinstance(adapter_request, dict):
        errors.append("report methodology.adapterRequest must be an object")
        return errors
    power_preference = adapter_request.get("powerPreference")
    if power_preference not in VALID_POWER_PREFERENCES:
        errors.append(
            "report methodology.adapterRequest.powerPreference must be one of "
            f"{sorted(VALID_POWER_PREFERENCES)}"
        )
    native_trace = payload.get("nativeMetalTrace")
    if not isinstance(native_trace, dict):
        errors.append("report methodology.nativeMetalTrace must be an object")
    else:
        requested = native_trace.get("requested")
        if not isinstance(requested, bool):
            errors.append("report methodology.nativeMetalTrace.requested must be bool")
        if native_trace.get("traceId") != NATIVE_METAL_TRACE_ID:
            errors.append("report methodology.nativeMetalTrace.traceId mismatch")
        if native_trace.get("environmentVariable") != "DOE_METAL_BROWSER_TRACE_PATH":
            errors.append("report methodology.nativeMetalTrace.environmentVariable mismatch")
        if native_trace.get("evidenceClass") != "diagnostic_only":
            errors.append("report methodology.nativeMetalTrace.evidenceClass must be diagnostic_only")
        if native_trace.get("timingsPerturbed") is not requested:
            errors.append("report methodology.nativeMetalTrace.timingsPerturbed mismatch")
        if native_trace.get("scoreEligible") is requested:
            errors.append("report methodology.nativeMetalTrace.scoreEligible mismatch")
        config_path = native_trace.get("configPath")
        config_hash = native_trace.get("configSha256")
        if not isinstance(config_path, str) or not config_path:
            errors.append("report methodology.nativeMetalTrace.configPath missing")
        if not is_hash_hex(config_hash):
            errors.append("report methodology.nativeMetalTrace.configSha256 must be sha256 hex")
        elif isinstance(config_path, str) and config_path:
            resolved_config = Path(config_path)
            if not resolved_config.exists():
                errors.append("report methodology.nativeMetalTrace.configPath does not exist")
            elif file_sha256(resolved_config) != config_hash:
                errors.append("report methodology.nativeMetalTrace.configSha256 mismatch")
    return errors


def check_native_metal_trace_evidence(
    payload: Any,
    row_label: str,
    requested: bool,
    selected_runtime: str,
) -> list[str]:
    errors: list[str] = []
    if not isinstance(payload, dict):
        return [f"{row_label}: nativeMetalTrace evidence missing"]
    expected_enabled = requested and selected_runtime == "doe"
    if payload.get("requested") is not requested:
        errors.append(f"{row_label}: nativeMetalTrace.requested mismatch")
    if payload.get("enabled") is not expected_enabled:
        errors.append(f"{row_label}: nativeMetalTrace.enabled mismatch")
    if payload.get("traceId") != NATIVE_METAL_TRACE_ID:
        errors.append(f"{row_label}: nativeMetalTrace.traceId mismatch")
    if payload.get("traceKind") != NATIVE_METAL_TRACE_KIND:
        errors.append(f"{row_label}: nativeMetalTrace.traceKind mismatch")
    if payload.get("evidenceClass") != "diagnostic_only":
        errors.append(f"{row_label}: nativeMetalTrace.evidenceClass must be diagnostic_only")
    if payload.get("timingsPerturbed") is not expected_enabled:
        errors.append(f"{row_label}: nativeMetalTrace.timingsPerturbed mismatch")
    if not is_hash_hex(payload.get("configSha256")):
        errors.append(f"{row_label}: nativeMetalTrace.configSha256 must be sha256 hex")

    if not expected_enabled:
        expected_status = "not_applicable" if requested else "disabled"
        if payload.get("status") != expected_status:
            errors.append(f"{row_label}: nativeMetalTrace.status must be {expected_status}")
        return errors

    if payload.get("status") != "ok":
        errors.append(f"{row_label}: nativeMetalTrace.status must be ok")
    if payload.get("malformedRowCount") != 0:
        errors.append(f"{row_label}: nativeMetalTrace.malformedRowCount must be zero")
    row_count = payload.get("rowCount")
    byte_count = payload.get("byteCount")
    if not isinstance(row_count, int) or row_count <= 0:
        errors.append(f"{row_label}: nativeMetalTrace.rowCount must be positive")
    if not isinstance(byte_count, int) or byte_count <= 0:
        errors.append(f"{row_label}: nativeMetalTrace.byteCount must be positive")
    if payload.get("errors") != []:
        errors.append(f"{row_label}: nativeMetalTrace.errors must be empty")
    trace_hash = payload.get("traceSha256")
    if not is_hash_hex(trace_hash):
        errors.append(f"{row_label}: nativeMetalTrace.traceSha256 must be sha256 hex")
    totals = payload.get("totals")
    if not isinstance(totals, dict):
        errors.append(f"{row_label}: nativeMetalTrace.totals must be an object")
        totals = {}
    for field in NATIVE_METAL_TRACE_NUMERIC_FIELDS:
        value = totals.get(field)
        if not isinstance(value, int) or value < 0:
            errors.append(f"{row_label}: nativeMetalTrace.totals.{field} must be non-negative")
    if isinstance(totals.get("submissionCount"), int) and totals["submissionCount"] <= 0:
        errors.append(f"{row_label}: nativeMetalTrace.totals.submissionCount must be positive")

    trace_path_raw = payload.get("tracePath")
    if not isinstance(trace_path_raw, str) or not trace_path_raw:
        errors.append(f"{row_label}: nativeMetalTrace.tracePath missing")
        return errors
    trace_path = Path(trace_path_raw)
    if not trace_path.exists():
        errors.append(f"{row_label}: nativeMetalTrace.tracePath does not exist")
        return errors
    trace_bytes = trace_path.read_bytes()
    if len(trace_bytes) != byte_count:
        errors.append(f"{row_label}: nativeMetalTrace.byteCount mismatch")
    if hashlib.sha256(trace_bytes).hexdigest() != trace_hash:
        errors.append(f"{row_label}: nativeMetalTrace.traceSha256 mismatch")

    rows: list[dict[str, Any]] = []
    for line_index, line in enumerate(trace_bytes.decode("utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            errors.append(f"{row_label}: nativeMetalTrace row {line_index} is not valid JSON")
            continue
        if not isinstance(row, dict):
            errors.append(f"{row_label}: nativeMetalTrace row {line_index} must be an object")
            continue
        rows.append(row)
    if len(rows) != row_count:
        errors.append(f"{row_label}: nativeMetalTrace.rowCount mismatch")
    recomputed_totals = {field: 0 for field in NATIVE_METAL_TRACE_NUMERIC_FIELDS}
    for index, row in enumerate(rows, start=1):
        if row.get("schemaVersion") != 1 or row.get("traceKind") != NATIVE_METAL_TRACE_KIND:
            errors.append(f"{row_label}: nativeMetalTrace row {index} envelope mismatch")
        if row.get("sequence") != index:
            errors.append(f"{row_label}: nativeMetalTrace row {index} sequence mismatch")
        if not isinstance(row.get("directReadback"), bool):
            errors.append(f"{row_label}: nativeMetalTrace row {index} directReadback must be bool")
        for field in NATIVE_METAL_TRACE_NUMERIC_FIELDS:
            value = row.get(field)
            if not isinstance(value, int) or value < 0:
                errors.append(f"{row_label}: nativeMetalTrace row {index} {field} invalid")
                continue
            recomputed_totals[field] += value
    if totals and recomputed_totals != totals:
        errors.append(f"{row_label}: nativeMetalTrace totals mismatch")
    return errors


def category_for_manifest_row(row: dict[str, Any]) -> str:
    domain = row.get("domain")
    if isinstance(domain, str) and domain:
        return CATEGORY_BY_DOMAIN.get(domain, domain)
    return "uncategorized"


def category_for_workflow_row(row: dict[str, Any]) -> str:
    workflow_id = row.get("id")
    if isinstance(workflow_id, str) and workflow_id:
        return CATEGORY_BY_WORKFLOW_ID.get(workflow_id, "workflow")
    return "workflow"


def parse_report_workload_filter(
    report_payload: dict[str, Any],
    manifest_rows: list[dict[str, Any]],
    workflow_rows: list[dict[str, Any]],
    errors: list[str],
) -> set[str] | None:
    filter_payload = report_payload.get("workloadFilter")
    if filter_payload is None:
        return None
    if not isinstance(filter_payload, dict):
        errors.append("report workloadFilter must be an object")
        return None

    kind = filter_payload.get("kind")
    if kind == "none":
        return None
    if kind != "category":
        errors.append(f"report workloadFilter.kind invalid: {kind}")
        return None

    categories_raw = filter_payload.get("categories")
    if not isinstance(categories_raw, list) or not categories_raw:
        errors.append("report workloadFilter.categories must be a non-empty array for category filter")
        return set()
    categories: set[str] = set()
    for index, category in enumerate(categories_raw):
        if not isinstance(category, str) or not category.strip():
            errors.append(f"report workloadFilter.categories[{index}] must be a non-empty string")
            continue
        categories.add(category)

    expected_l1_after = sum(1 for row in manifest_rows if category_for_manifest_row(row) in categories)
    expected_l2_after = sum(1 for row in workflow_rows if category_for_workflow_row(row) in categories)
    expected_counts = {
        "l1RowsBeforeFilter": len(manifest_rows),
        "l1RowsAfterFilter": expected_l1_after,
        "l2RowsBeforeFilter": len(workflow_rows),
        "l2RowsAfterFilter": expected_l2_after,
    }
    for field, expected_value in expected_counts.items():
        actual_value = filter_payload.get(field)
        if actual_value != expected_value:
            errors.append(
                f"report workloadFilter.{field} mismatch: report={actual_value} expected={expected_value}"
            )
    if expected_l1_after == 0 and expected_l2_after == 0:
        errors.append("report workloadFilter selected no manifest/workflow rows")
    if report_payload.get("claimStatus") != "diagnostic":
        errors.append("filtered browser layered report must keep claimStatus=diagnostic")
    return categories


def check_report_coverage(
    report_payload: dict[str, Any],
    manifest: dict[str, Any],
    workflow_manifest: dict[str, Any],
    required_modes: list[str],
) -> list[str]:
    errors: list[str] = []

    if report_payload.get("schemaVersion") != 6:
        errors.append("report schemaVersion must be 6")
    report_kind = report_payload.get("reportKind")
    if report_kind != "browser-layered-diagnostic":
        errors.append(f"reportKind must be browser-layered-diagnostic (found {report_kind})")

    report_projection_hash = report_payload.get("projectionContractHash")
    if report_projection_hash != manifest["projectionContractHash"]:
        errors.append(
            "report projectionContractHash mismatch: "
            f"report={report_projection_hash} manifest={manifest['projectionContractHash']}"
        )
    errors.extend(check_workload_identity(report_payload.get("workloadIdentity"), manifest))

    mode_schedule = report_payload.get("modeSchedule", "grouped")
    if mode_schedule not in VALID_MODE_SCHEDULES:
        errors.append(f"report modeSchedule invalid: {mode_schedule}")
        mode_schedule = "grouped"
    errors.extend(check_report_methodology(report_payload.get("methodology"), mode_schedule))
    methodology = report_payload.get("methodology")
    native_trace_methodology = (
        methodology.get("nativeMetalTrace")
        if isinstance(methodology, dict)
        else None
    )
    native_trace_requested = (
        native_trace_methodology.get("requested") is True
        if isinstance(native_trace_methodology, dict)
        else False
    )

    invocation = report_payload.get("invocation")
    report_platform = invocation.get("platform") if isinstance(invocation, dict) else None
    if report_platform not in {"darwin", "linux", "win32"}:
        errors.append("report invocation.platform must be darwin, linux, or win32")
        report_platform = "unknown"

    env_evidence = report_payload.get("browserEnvironmentEvidence")
    if not isinstance(env_evidence, dict):
        errors.append("report missing browserEnvironmentEvidence object")

    mode_order = report_payload.get("modeOrder")
    if not isinstance(mode_order, list):
        errors.append("report missing modeOrder[]")
        mode_order = []
    else:
        for index, mode in enumerate(mode_order):
            if mode not in VALID_REPORT_MODES:
                errors.append(f"modeOrder[{index}] invalid mode: {mode}")

    for mode in required_modes:
        if mode not in mode_order:
            errors.append(f"required mode missing from modeOrder: {mode}")

    mode_run_details_raw = report_payload.get("modeRunDetails")
    mode_run_details: dict[str, dict[str, Any]] = {}
    if not isinstance(mode_run_details_raw, list):
        errors.append("report missing modeRunDetails[]")
    else:
        for index, detail in enumerate(mode_run_details_raw):
            if not isinstance(detail, dict):
                errors.append(f"modeRunDetails[{index}] is not an object")
                continue
            detail_mode = detail.get("mode")
            if detail_mode not in VALID_REPORT_MODES:
                errors.append(f"modeRunDetails[{index}] has invalid mode: {detail_mode}")
                continue
            schedule_layer = detail.get("scheduleLayer", "all")
            schedule_unit = detail.get("scheduleUnit", "all")
            if not isinstance(schedule_layer, str) or not schedule_layer:
                errors.append(f"modeRunDetails[{index}] missing scheduleLayer")
            if not isinstance(schedule_unit, str) or not schedule_unit:
                errors.append(f"modeRunDetails[{index}] missing scheduleUnit")
            schedule_pass = detail.get("schedulePass", 1)
            if not isinstance(schedule_pass, int) or schedule_pass <= 0:
                errors.append(f"modeRunDetails[{index}] schedulePass must be a positive integer")
            runtime_evidence = detail.get("runtimeEvidence")
            runtime_selection = (
                runtime_evidence.get("runtimeSelection")
                if isinstance(runtime_evidence, dict)
                else None
            )
            selected_runtime = (
                runtime_selection.get("selectedRuntime")
                if isinstance(runtime_selection, dict)
                else str(detail_mode)
            )
            errors.extend(
                check_native_metal_trace_evidence(
                    runtime_evidence.get("nativeMetalTrace")
                    if isinstance(runtime_evidence, dict)
                    else None,
                    f"modeRunDetails[{index}]",
                    native_trace_requested,
                    selected_runtime,
                )
            )
            if str(detail_mode) not in mode_run_details:
                mode_run_details[str(detail_mode)] = detail

    for mode in required_modes:
        detail = mode_run_details.get(mode)
        if detail is None:
            errors.append(f"modeRunDetails missing required mode: {mode}")
            continue
        errors.extend(check_trace_hash_fields(detail, f"modeRunDetails[{mode}]"))
        runtime_evidence = detail.get("runtimeEvidence")
        if not isinstance(runtime_evidence, dict):
            errors.append(f"modeRunDetails[{mode}] missing runtimeEvidence object")
            continue
        if runtime_evidence.get("modeRequested") != mode:
            errors.append(f"modeRunDetails[{mode}] runtimeEvidence.modeRequested mismatch")
        detail_runtime_selection = detail.get("runtimeSelection")
        evidence_runtime_selection = runtime_evidence.get("runtimeSelection")
        if not isinstance(detail_runtime_selection, dict):
            errors.append(f"modeRunDetails[{mode}] missing runtimeSelection object")
        elif detail_runtime_selection != evidence_runtime_selection:
            errors.append(f"modeRunDetails[{mode}] runtimeSelection drift")
        errors.extend(
            check_runtime_selection(
                evidence_runtime_selection,
                f"modeRunDetails[{mode}]",
                mode,
            )
        )
        selected_runtime = (
            evidence_runtime_selection.get("selectedRuntime")
            if isinstance(evidence_runtime_selection, dict)
            else mode
        )
        compiler_mode = (
            selected_runtime
            if selected_runtime in VALID_SELECTED_RUNTIMES
            else mode
        )
        if not isinstance(runtime_evidence.get("pageTargetKind"), str):
            errors.append(f"modeRunDetails[{mode}] missing runtimeEvidence.pageTargetKind")
        if not isinstance(runtime_evidence.get("browserVersion"), str):
            errors.append(f"modeRunDetails[{mode}] missing runtimeEvidence.browserVersion")
        if not isinstance(runtime_evidence.get("userAgent"), str):
            errors.append(f"modeRunDetails[{mode}] missing runtimeEvidence.userAgent")
        errors.extend(check_adapter_identity(detail.get("runtimeProbe"), f"modeRunDetails[{mode}]"))
        errors.extend(
            check_active_runtime_proof(
                runtime_evidence,
                detail.get("runtimeProbe"),
                f"modeRunDetails[{mode}]",
                compiler_mode,
                report_platform,
            )
        )
        errors.extend(
            check_shader_compiler_identity(
                detail.get("shaderCompilerIdentity"),
                f"modeRunDetails[{mode}]",
                compiler_mode,
            )
        )

    report_l1 = report_payload.get("l1")
    report_l2 = report_payload.get("l2")
    if not isinstance(report_l1, dict):
        return errors + ["report missing object field l1"]
    if not isinstance(report_l2, dict):
        return errors + ["report missing object field l2"]

    report_l1_rows_raw = report_l1.get("rows")
    report_l2_rows_raw = report_l2.get("rows")
    if not isinstance(report_l1_rows_raw, list):
        return errors + ["report.l1 missing array field rows"]
    if not isinstance(report_l2_rows_raw, list):
        return errors + ["report.l2 missing array field rows"]

    report_l1_rows: dict[str, dict[str, Any]] = {}
    for index, row_raw in enumerate(report_l1_rows_raw):
        if not isinstance(row_raw, dict):
            errors.append(f"report.l1.rows[{index}] is not an object")
            continue
        workload_id = row_raw.get("sourceWorkloadId")
        if not isinstance(workload_id, str) or not workload_id.strip():
            errors.append(f"report.l1.rows[{index}] missing sourceWorkloadId")
            continue
        report_l1_rows[workload_id] = row_raw

    report_l2_rows: dict[str, dict[str, Any]] = {}
    for index, row_raw in enumerate(report_l2_rows_raw):
        if not isinstance(row_raw, dict):
            errors.append(f"report.l2.rows[{index}] is not an object")
            continue
        workflow_id = row_raw.get("id")
        if not isinstance(workflow_id, str) or not workflow_id.strip():
            errors.append(f"report.l2.rows[{index}] missing id")
            continue
        report_l2_rows[workflow_id] = row_raw

    manifest_rows = manifest["rows"]
    workflow_rows = workflow_manifest["rows"]
    focus_categories = parse_report_workload_filter(
        report_payload,
        manifest_rows,
        workflow_rows,
        errors,
    )
    required_l1_ids = [
        row["sourceWorkloadId"]
        for row in manifest_rows
        if row["projectionClass"] in {"high", "medium"}
        and (focus_categories is None or category_for_manifest_row(row) in focus_categories)
    ]

    if focus_categories is not None:
        for workload_id, report_row in report_l1_rows.items():
            if category_for_manifest_row(report_row) not in focus_categories:
                errors.append(f"report contains L1 row outside workloadFilter: {workload_id}")
        for workflow_id, report_row in report_l2_rows.items():
            if category_for_workflow_row(report_row) not in focus_categories:
                errors.append(f"report contains L2 row outside workloadFilter: {workflow_id}")

    for manifest_row in manifest_rows:
        workload_id = manifest_row["sourceWorkloadId"]
        if focus_categories is not None and category_for_manifest_row(manifest_row) not in focus_categories:
            continue
        report_row = report_l1_rows.get(workload_id)
        if report_row is None:
            if workload_id in required_l1_ids:
                errors.append(f"report missing required L1 row: {workload_id}")
            continue
        if report_row.get("claimScope") != manifest_row["claimScope"]:
            errors.append(f"L1 row claimScope drift for {workload_id}")
        if report_row.get("comparabilityExpectation") != manifest_row["comparabilityExpectation"]:
            errors.append(f"L1 row comparabilityExpectation drift for {workload_id}")
        if report_row.get("requiredStatus") != manifest_row["requiredStatus"]:
            errors.append(f"L1 row requiredStatus drift for {workload_id}")
        if report_row.get("browserWorkload") != manifest_row["browserWorkload"]:
            errors.append(f"L1 row browserWorkload drift for {workload_id}")

        if required_modes:
            runtimes = report_row.get("runtimes")
            if not isinstance(runtimes, dict):
                errors.append(f"report row missing runtimes object: {workload_id}")
                continue
            for mode in required_modes:
                mode_result = runtimes.get(mode)
                if not isinstance(mode_result, dict):
                    errors.append(
                        f"report row missing required mode '{mode}' result: {workload_id}"
                    )
                    continue
                errors.extend(check_mode_result(mode_result, f"L1:{workload_id}", mode))
                errors.extend(
                    check_source_kernel_runtime_evidence(
                        mode_result,
                        manifest_row,
                        f"L1:{workload_id}",
                        mode,
                    )
                )
                errors.extend(
                    check_direct_runtime_evidence(
                        mode_result,
                        manifest_row,
                        f"L1:{workload_id}",
                        mode,
                    )
                )
                errors.extend(
                    check_indirect_runtime_evidence(
                        mode_result,
                        manifest_row,
                        f"L1:{workload_id}",
                        mode,
                    )
                )
                errors.extend(
                    check_render_runtime_evidence(
                        mode_result,
                        manifest_row,
                        f"L1:{workload_id}",
                        mode,
                    )
                )
            errors.extend(
                check_source_kernel_cross_runtime_parity(
                    report_row,
                    manifest_row,
                    f"L1:{workload_id}",
                )
            )
            errors.extend(
                check_render_cross_runtime_parity(
                    report_row,
                    manifest_row,
                    f"L1:{workload_id}",
                )
            )

    required_workflow_ids = [
        row["id"]
        for row in workflow_rows
        if row["required"]
        and (focus_categories is None or category_for_workflow_row(row) in focus_categories)
    ]
    for workflow_row in workflow_rows:
        workflow_id = workflow_row["id"]
        if focus_categories is not None and category_for_workflow_row(workflow_row) not in focus_categories:
            continue
        report_row = report_l2_rows.get(workflow_id)
        if report_row is None:
            if workflow_id in required_workflow_ids:
                errors.append(f"report missing required workflow row: {workflow_id}")
            continue

        if report_row.get("claimScope") != workflow_row["claimScope"]:
            errors.append(f"L2 row claimScope drift for {workflow_id}")
        if report_row.get("requiredStatus") != workflow_row["requiredStatus"]:
            errors.append(f"L2 row requiredStatus drift for {workflow_id}")
        if workflow_row.get("scenarioTemplate") == VISUAL_RESOURCE_TEMPLATE:
            resource_path = workflow_row.get("resourcePath")
            resource_sha256 = workflow_row.get("resourceSha256")
            if report_row.get("resourcePath") != resource_path:
                errors.append(f"L2 row resourcePath drift for {workflow_id}")
            if report_row.get("resourceSha256") != resource_sha256:
                errors.append(f"L2 row resourceSha256 drift for {workflow_id}")
            if report_row.get("resourceDependencies", {}) != workflow_row.get("resourceDependencies", {}):
                errors.append(f"L2 row resourceDependencies drift for {workflow_id}")

        if required_modes:
            runtimes = report_row.get("runtimes")
            if not isinstance(runtimes, dict):
                errors.append(f"workflow row missing runtimes object: {workflow_id}")
                continue
            for mode in required_modes:
                mode_result = runtimes.get(mode)
                if not isinstance(mode_result, dict):
                    errors.append(
                        f"workflow row missing required mode '{mode}' result: {workflow_id}"
                    )
                    continue
                errors.extend(check_mode_result(mode_result, f"L2:{workflow_id}", mode))
                if workflow_row.get("scenarioTemplate") == VISUAL_RESOURCE_TEMPLATE:
                    metrics = mode_result.get("metrics")
                    if not isinstance(metrics, dict):
                        errors.append(f"L2:{workflow_id}: metrics missing for mode '{mode}'")
                    elif metrics.get("resourceSha256") != workflow_row.get("resourceSha256"):
                        errors.append(
                            f"L2:{workflow_id}: metrics.resourceSha256 drift for mode '{mode}'"
                        )

    return errors


def check_promotion_approvals(
    approvals: dict[str, Any],
    workflow_manifest: dict[str, Any],
) -> list[str]:
    errors: list[str] = []
    workflow_required = workflow_manifest["requiredApprovals"]
    approval_required = approvals["requiredApprovals"]
    for role in approval_required:
        if role not in workflow_required:
            errors.append(f"promotion approvals role not workflow-required: {role}")
    for role in workflow_required:
        if role not in approval_required:
            errors.append(f"promotion approvals missing required role declaration: {role}")

        role_approval = approvals["approvals"].get(role)
        if not isinstance(role_approval, dict):
            errors.append(f"promotion approvals missing role object: {role}")
            continue
        if not role_approval.get("approved"):
            errors.append(f"promotion approval not granted: {role}")
            continue
        if not isinstance(role_approval.get("by"), str) or not role_approval["by"].strip():
            errors.append(f"promotion approval missing 'by' for {role}")
        if not isinstance(role_approval.get("at"), str) or not role_approval["at"].strip():
            errors.append(f"promotion approval missing 'at' for {role}")
    return errors


def summarize(manifest_rows: list[dict[str, Any]]) -> dict[str, int]:
    summary = {
        "rowCount": len(manifest_rows),
        "high": 0,
        "medium": 0,
        "non_projectable": 0,
        "l1_browser_api": 0,
        "l0_only": 0,
    }
    for row in manifest_rows:
        summary[row["projectionClass"]] = summary.get(row["projectionClass"], 0) + 1
        summary[row["layerTarget"]] = summary.get(row["layerTarget"], 0) + 1
    return summary


def main() -> int:
    args = parse_args()

    workloads_path = Path(args.workloads).resolve()
    manifest_path = Path(args.manifest).resolve()
    workflows_path = Path(args.workflows).resolve()

    workloads_payload = load_json(workloads_path)
    manifest_payload = load_json(manifest_path)
    workflows_payload = load_json(workflows_path)

    workload_rows = parse_workloads(workloads_payload)
    manifest = parse_projection_manifest(manifest_payload)
    workflow_manifest = parse_workflow_manifest(workflows_payload)

    errors: list[str] = []
    errors.extend(check_projection_completeness(workload_rows, manifest["rows"]))
    errors.extend(check_projection_hash_sync(manifest, workloads_path))
    errors.extend(check_source_kernel_hash_sync(manifest["rows"]))
    errors.extend(check_component_command_hash_sync(manifest["rows"]))

    required_modes = parse_required_modes(args.require_modes)
    if args.report:
        report_payload = load_json(Path(args.report).resolve())
        errors.extend(
            check_report_coverage(
                report_payload,
                manifest,
                workflow_manifest,
                required_modes,
            )
        )

    promotion_checked = False
    if args.require_promotion_approvals:
        promotion_checked = True
        approvals_payload = load_json(Path(args.promotion_approvals).resolve())
        approvals = parse_promotion_approvals(approvals_payload)
        errors.extend(check_promotion_approvals(approvals, workflow_manifest))

    status = {
        "ok": len(errors) == 0,
        "errorCount": len(errors),
        "errors": errors,
        "summary": summarize(manifest["rows"]),
        "requiredModes": required_modes,
        "reportChecked": bool(args.report),
        "promotionChecked": promotion_checked,
        "projectionContractHash": manifest["projectionContractHash"],
        "sourceWorkloadsSha256": manifest["sourceWorkloadsSha256"],
    }

    if args.emit_json:
        print(json.dumps(status, indent=2))
    else:
        print(
            "browser-benchmark-superset-check "
            f"ok={status['ok']} errors={status['errorCount']} "
            f"rows={status['summary']['rowCount']}"
        )
        print(
            "  classes: "
            f"high={status['summary']['high']} "
            f"medium={status['summary']['medium']} "
            f"non_projectable={status['summary']['non_projectable']}"
        )
        print(
            "  targets: "
            f"l1_browser_api={status['summary']['l1_browser_api']} "
            f"l0_only={status['summary']['l0_only']}"
        )
        for error in errors:
            print(f"  - {error}")

    return 0 if status["ok"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
