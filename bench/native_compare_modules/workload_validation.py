"""Checks on the workloads and commands of a comparison before anything runs."""

from __future__ import annotations

import platform
from pathlib import Path

from bench.lib.bench_utils import (
    HOST_ALLOWED_GPU_BACKENDS,
    backend_from_token,
    extract_backends_from_command,
)
from native_compare_modules.config_support import Workload
from native_compare_modules.runner import command_for


def template_boundary(template: str) -> str:
    """What a command template executes: the normalized plan, the commands file, or neither."""
    if "--plan" in template:
        return "plan"
    return "commands" if "--commands" in template else ""


def enforce_strict_plan_boundary_symmetry(
    *,
    workloads: list[Workload],
    baseline_command_template: str,
    comparison_command_template: str,
    comparability_mode: str,
) -> None:
    """Refuse a strict comparison that runs the plan on one side and the commands file on the other."""
    baseline = template_boundary(baseline_command_template)
    comparison = template_boundary(comparison_command_template)
    if comparability_mode != "strict" or not baseline or not comparison or baseline == comparison:
        return
    affected = [workload.id for workload in workloads if workload.comparable and workload.runner_type != "compilation"]
    if affected:
        raise ValueError(
            "a strict comparison must execute the plan or the commands file on both sides "
            f"(baseline={baseline}, comparison={comparison}): " + ", ".join(affected)
        )


def infer_workload_queue_sync_mode(workload: Workload) -> str:
    queue_sync_mode = "deferred" if getattr(workload, "domain", "") == "upload" else "per-command"
    for index, arg in enumerate(workload.extra_args):
        if arg == "--queue-sync-mode" and index + 1 < len(workload.extra_args):
            queue_sync_mode = workload.extra_args[index + 1]
    return queue_sync_mode


def infer_workload_backends(
    *,
    workload: Workload,
    baseline_command_template: str,
    comparison_command_template: str,
) -> set[str]:
    probe_root = Path("bench/out/scratch/host-backend-policy-probe")
    queue_sync_mode = infer_workload_queue_sync_mode(workload)
    baseline_command = command_for(
        baseline_command_template,
        workload=workload,
        workload_id=workload.id,
        commands_path=workload.commands_path,
        plan_path=getattr(workload, "plan_path", ""),
        trace_jsonl=probe_root / f"{workload.id}.baseline.ndjson",
        trace_meta=probe_root / f"{workload.id}.baseline.meta.json",
        queue_sync_mode=queue_sync_mode,
        upload_buffer_usage=workload.baseline_upload_buffer_usage,
        upload_submit_every=workload.baseline_upload_submit_every,
        extra_args=workload.extra_args,
    )
    comparison_command = command_for(
        comparison_command_template,
        workload=workload,
        workload_id=workload.id,
        commands_path=workload.commands_path,
        plan_path=getattr(workload, "plan_path", ""),
        trace_jsonl=probe_root / f"{workload.id}.comparison.ndjson",
        trace_meta=probe_root / f"{workload.id}.comparison.meta.json",
        queue_sync_mode=queue_sync_mode,
        upload_buffer_usage=workload.comparison_upload_buffer_usage,
        upload_submit_every=workload.comparison_upload_submit_every,
        extra_args=workload.extra_args,
    )
    detected = extract_backends_from_command(baseline_command)
    detected.update(extract_backends_from_command(comparison_command))
    if not detected:
        api_backend = backend_from_token(workload.api)
        if api_backend:
            detected.add(api_backend)
    return detected


def enforce_host_backend_policy(
    *,
    workloads: list[Workload],
    baseline_command_template: str,
    comparison_command_template: str,
) -> None:
    host_name = platform.system().strip()
    host_key = host_name.lower()
    allowed_backends = HOST_ALLOWED_GPU_BACKENDS.get(host_key)
    if not allowed_backends:
        return

    violations: list[str] = []
    for workload in workloads:
        if getattr(workload, "runner_type", "zig-runtime") != "zig-runtime":
            continue
        detected = infer_workload_backends(
            workload=workload,
            baseline_command_template=baseline_command_template,
            comparison_command_template=comparison_command_template,
        )
        disallowed = sorted(backend for backend in detected if backend not in allowed_backends)
        if disallowed:
            violations.append(f"{workload.id}: {', '.join(disallowed)}")

    if violations:
        allowed_text = ", ".join(sorted(allowed_backends))
        raise ValueError(
            f"host/backend policy violation on {host_name}: allowed backends are [{allowed_text}]. "
            "Use an OS-appropriate benchmark config (Metal on macOS, Vulkan on Linux, D3D12 on Windows). "
            "Blocked workload backends: "
            + "; ".join(violations)
        )
