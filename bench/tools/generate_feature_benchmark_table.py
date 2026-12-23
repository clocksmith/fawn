#!/usr/bin/env python3
"""Generate Dawn-vs-Doe feature and benchmark coverage markdown table."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path


CAPABILITY_TO_WORKLOADS: dict[str, list[str]] = {
    "queue_sync_mode": ["upload_write_buffer_64kb", "render_draw_indexed_baseline"],
    "render_draw_offsets": ["render_draw_throughput_baseline"],
    "render_draw_indexed": ["render_draw_indexed_baseline", "render_multidraw_indexed"],
    "render_core_api_surface": [
        "render_draw_throughput_baseline",
        "render_draw_state_bindings",
        "render_draw_indexed_baseline",
    ],
    "render_pass_state_bindings": [
        "render_draw_state_bindings",
        "render_draw_redundant_pipeline_bindings",
    ],
    "render_draw_encode_modes": [
        "render_draw_throughput_baseline",
        "render_bundle_dynamic_bindings",
    ],
    "textured_render_workload_contract": [
        "texture_sampling_raster_baseline",
        "texture_sampler_write_query_destroy",
        "texture_sampler_write_query_destroy_mip8",
    ],
    "render_bundle_execution": [
        "render_bundle_dynamic_bindings",
        "render_bundle_dynamic_pipeline_bindings",
    ],
    "surface_presentation": ["surface_presentation"],
    "async_pipeline_diagnostics": ["pipeline_async_diagnostics"],
    "render_pass_state_space": [
        "render_draw_state_bindings",
        "render_draw_redundant_pipeline_bindings",
        "render_draw_indexed_baseline",
    ],
    "timestamp_query_claimability": [
        "compute_indirect_timestamp",
        "render_multidraw",
    ],
    "feature_buffer_map_extended_usages": [
        "resource_buffer_map_readback_1kb",
        "resource_buffer_map_readback_64kb",
        "resource_buffer_map_write_1kb",
        "resource_buffer_map_write_64kb",
        "resource_buffer_map_partial_read_4kb",
        "resource_buffer_map_partial_write_64kb",
        "resource_buffer_map_unmap_storm",
    ],
    "feature_multi_draw_indirect": [
        "compute_dispatch_indirect_single",
        "compute_dispatch_indirect_live_args",
        "compute_dispatch_indirect_large_args",
        "compute_dispatch_workgroups_2d_sweep",
        "compute_dispatch_workgroups_3d_sweep",
        "compute_dispatch_workgroups_indirect_pipeline_switch",
        "render_draw_indexed_indirect_u16",
        "render_draw_indexed_indirect_u32",
        "render_draw_indirect_legacy_equivalent",
    ],
    "texture_query_assertions": [
        "texture_sampler_write_query_destroy",
        "texture_sampler_write_query_destroy_mip8",
    ],
    "p0_buffer_destroy_and_barrier_clear": ["resource_lifecycle"],
    "p0_compute_indirect_async_timestamp": ["compute_indirect_timestamp"],
    "p0_query_set_introspection_lifecycle": [
        "compute_indirect_timestamp",
        "render_multidraw",
        "render_multidraw_indexed",
    ],
    "p0_render_occlusion_multidraw_timestamp": [
        "render_multidraw",
        "render_multidraw_indexed",
    ],
    "p0_device_destroy_lifecycle": ["resource_lifecycle"],
    "p0_render_pixel_local_storage_barrier": [
        "render_pixel_local_storage_barrier",
        "render_pixel_local_storage_barrier_500",
    ],
    "p1_capability_introspection_surface": [
        "capability_introspection",
        "capability_introspection_500",
    ],
    "p1_resource_table_immediates_surface": [
        "resource_table_immediates",
        "resource_table_immediates_500",
    ],
    "p2_lifecycle_addref_surface": [
        "lifecycle_refcount",
        "lifecycle_refcount_200",
    ],
}

FEATURE_INVENTORY_WORKLOADS = [
    "capability_introspection",
    "capability_introspection_500",
]


def _workloads_for_capability(capability_id: str) -> list[str]:
    mapped = CAPABILITY_TO_WORKLOADS.get(capability_id)
    if mapped is not None:
        return mapped
    if capability_id.startswith("feature_"):
        return FEATURE_INVENTORY_WORKLOADS
    return []


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--coverage",
        default="config/webgpu-capability-inventory.json",
        help="Capability inventory JSON path.",
    )
    parser.add_argument(
        "--workloads",
        default="bench/workloads/workloads.amd.vulkan.json",
        help="Workloads config JSON path.",
    )
    parser.add_argument(
        "--dawn-map",
        default="bench/dawn_workload_map.amd.autodiscover.json",
        help="Dawn workload map JSON path.",
    )
    parser.add_argument(
        "--out",
        default="bench/out/dawn-vs-doe-feature-benchmark-coverage.md",
        help="Output markdown file path.",
    )
    return parser.parse_args()


def _load_json(path: str) -> dict:
    return json.loads(Path(path).read_text())


def _compact(text: str, max_len: int = 110) -> str:
    value = " ".join(text.split())
    if len(value) <= max_len:
        return value
    return value[: max_len - 1] + "…"


def _benchmark_class(item: dict[str, object]) -> str:
    value = item.get("benchmarkClass")
    if isinstance(value, str) and value in ("comparable", "directional"):
        return value
    return "comparable"


def _measure_dawn_header_api_surface_coverage() -> tuple[int, int, float]:
    header = Path("bench/vendor/dawn/third_party/webgpu-headers/src/webgpu.h")
    header_text = header.read_text(errors="ignore")
    header_symbols = set(re.findall(r"\b(wgpu[A-Za-z0-9_]+)\s*\(", header_text))
    doe_symbols: set[str] = set()
    for source in Path("runtime/c/native").rglob("*.[ch]"):
        text = source.read_text(errors="ignore")
        doe_symbols.update(re.findall(r"\b(wgpu[A-Za-z0-9_]+)\b", text))
    if not header_symbols:
        return (0, 0, 0.0)
    covered = len(header_symbols & doe_symbols)
    total = len(header_symbols)
    percent = (covered * 100.0) / total
    return covered, total, percent


def main() -> int:
    args = parse_args()
    coverage = _load_json(args.coverage)
    workloads = _load_json(args.workloads)
    dawn_map = _load_json(args.dawn_map).get("filters", {})

    known_workloads = {entry["id"] for entry in workloads.get("workloads", [])}
    comparable_workloads = {
        entry["id"]
        for entry in workloads.get("workloads", [])
        if isinstance(entry, dict) and entry.get("comparable") is True
    }
    rows: list[str] = []
    implemented = 0
    partial = 0
    tracked = 0
    planned = 0
    blocked = 0
    mapped_capability_count = 0
    comparable_mapped_capability_count = 0
    comparable_eligible_capability_count = 0
    comparable_eligible_mapped_capability_count = 0
    directional_capability_ids: list[str] = []

    for item in coverage.get("coverage", []):
        status = item.get("status", "unknown")
        if status == "implemented":
            implemented += 1
        elif status == "partial":
            partial += 1
        elif status == "tracked":
            tracked += 1
        elif status == "planned":
            planned += 1
        elif status == "blocked":
            blocked += 1
        else:
            planned += 1
        capability_id = item.get("capabilityId", "")
        benchmark_class = _benchmark_class(item)
        if benchmark_class == "directional":
            directional_capability_ids.append(capability_id)
        else:
            comparable_eligible_capability_count += 1
        workload_ids = [workload for workload in _workloads_for_capability(capability_id) if workload in known_workloads]
        if workload_ids:
            mapped_capability_count += 1
            if any(workload in comparable_workloads for workload in workload_ids):
                comparable_mapped_capability_count += 1
                if benchmark_class == "comparable":
                    comparable_eligible_mapped_capability_count += 1
        if not workload_ids:
            workload_field = "n/a"
            dawn_field = "n/a"
        else:
            workload_field = ", ".join(f"`{workload}`" for workload in workload_ids)
            dawn_filters = []
            for workload in workload_ids:
                mapped = dawn_map.get(workload)
                if mapped and mapped not in dawn_filters:
                    dawn_filters.append(mapped)
            dawn_field = "<br>".join(f"`{flt}`" for flt in dawn_filters) if dawn_filters else "n/a"
        rows.append(
            "| `{capability}` | `{status}` | `{priority}` | `{benchmark_class}` | {contract} | {workloads} | {dawn} |".format(
                capability=capability_id,
                status=status,
                priority=item.get("priority", ""),
                benchmark_class=benchmark_class,
                contract=_compact(item.get("contract", "")),
                workloads=workload_field,
                dawn=dawn_field,
            )
        )

    total_capabilities = len(coverage.get("coverage", []))
    tracked_inventory_count = total_capabilities - planned
    tracked_inventory_percent = (tracked_inventory_count * 100.0 / total_capabilities) if total_capabilities else 0.0
    implemented_completion_percent = (implemented * 100.0 / total_capabilities) if total_capabilities else 0.0
    mapped_capability_percent = (mapped_capability_count * 100.0 / total_capabilities) if total_capabilities else 0.0
    comparable_mapped_capability_percent = (
        (comparable_mapped_capability_count * 100.0 / total_capabilities)
        if total_capabilities
        else 0.0
    )
    comparable_eligible_mapped_capability_percent = (
        (comparable_eligible_mapped_capability_count * 100.0 / comparable_eligible_capability_count)
        if comparable_eligible_capability_count
        else 0.0
    )
    directional_capability_count = len(directional_capability_ids)
    directional_capability_percent = (
        (directional_capability_count * 100.0 / total_capabilities)
        if total_capabilities
        else 0.0
    )
    dawn_header_covered, dawn_header_total, dawn_header_percent = _measure_dawn_header_api_surface_coverage()

    output = [
        "# Dawn vs Doe Feature + Benchmark Coverage",
        "",
        "| Metric | % | How it was measured |",
        "|---|---:|---|",
        "| Spec-universe inventory tracking completion | {percent:.1f}% ({done}/{total}) | `config/webgpu-capability-inventory.json` entries not in `planned` state |".format(
            percent=tracked_inventory_percent,
            done=tracked_inventory_count,
            total=total_capabilities,
        ),
        "| Runtime-implemented capability completion | {percent:.1f}% ({done}/{total}) | `config/webgpu-capability-inventory.json` entries with `status=implemented` |".format(
            percent=implemented_completion_percent,
            done=implemented,
            total=total_capabilities,
        ),
        "| Dawn header API-surface reference coverage (estimate) | {percent:.2f}% ({done}/{total}) | Dawn header `bench/vendor/dawn/third_party/webgpu-headers/src/webgpu.h` vs `wgpu*` symbols referenced in `runtime/c/native` |".format(
            percent=dawn_header_percent,
            done=dawn_header_covered,
            total=dawn_header_total,
        ),
        "| Capability-to-benchmark mapping coverage | {percent:.2f}% ({done}/{total}) | `CAPABILITY_TO_WORKLOADS` intersection with `{workloads}` |".format(
            percent=mapped_capability_percent,
            done=mapped_capability_count,
            total=total_capabilities,
            workloads=args.workloads,
        ),
        "| Comparable capability benchmark coverage | {percent:.2f}% ({done}/{total}) | Capabilities with at least one mapped workload where `comparable=true` in `{workloads}` |".format(
            percent=comparable_mapped_capability_percent,
            done=comparable_mapped_capability_count,
            total=total_capabilities,
            workloads=args.workloads,
        ),
        "| Comparable capability benchmark coverage (eligible-only) | {percent:.2f}% ({done}/{total}) | Excludes capability entries with `benchmarkClass=directional` in `config/webgpu-capability-inventory.json` |".format(
            percent=comparable_eligible_mapped_capability_percent,
            done=comparable_eligible_mapped_capability_count,
            total=comparable_eligible_capability_count,
        ),
        "| Directional-only capability domains | {percent:.2f}% ({done}/{total}) | Capability entries with `benchmarkClass=directional` in `config/webgpu-capability-inventory.json` |".format(
            percent=directional_capability_percent,
            done=directional_capability_count,
            total=total_capabilities,
        ),
        "",
        f"- generatedFrom: `{args.coverage}` + `{args.workloads}` + `{args.dawn_map}`",
        f"- totals: implemented={implemented}, partial={partial}, tracked={tracked}, planned={planned}, blocked={blocked}",
        "- directionalCapabilityIds: {ids}".format(
            ids=", ".join(f"`{capability_id}`" for capability_id in sorted(directional_capability_ids))
            if directional_capability_ids
            else "none"
        ),
        "",
        "| Capability | Status | Priority | Benchmark Class | Fawn Contract | Benchmark Workloads | Dawn Baseline Filter(s) |",
        "|---|---|---|---|---|---|---|",
    ]
    output.extend(rows)

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(output) + "\n")
    print(f"wrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
