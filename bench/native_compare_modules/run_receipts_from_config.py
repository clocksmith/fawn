"""Expand a compare config into explicit one-side run receipts."""

from __future__ import annotations

import argparse
from pathlib import Path
from typing import Sequence

from bench.lib import output_paths
from native_compare_modules import artifact_benchmarking as artifact_benchmarking_mod
from native_compare_modules import config_support as config_support_mod
from native_compare_modules import config_support_defaults
from native_compare_modules import executor_registry as executor_registry_mod
from native_compare_modules import workload_validation as workload_validation_mod


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--side",
        required=True,
        choices=("baseline", "comparison"),
        help="Which side of the compare config to execute as standalone run receipts.",
    )
    known_args, remaining = parser.parse_known_args(argv)
    args = config_support_mod.parse_args(remaining)
    args.side = known_args.side
    return args


def _resolve_side_details(args: argparse.Namespace, side: str) -> tuple[str, str, str]:
    product = getattr(args, f"{side}_name")
    configured_executor = getattr(args, f"{side}_executor_id", "")
    if configured_executor:
        template = executor_registry_mod.resolve_executor_command_template(configured_executor)
    else:
        template = getattr(args, f"{side}_command_template", "")
    return product, configured_executor or product, template


def _validate_workloads(args: argparse.Namespace, workloads: list[config_support_mod.Workload]) -> None:
    """Each side runs in its own process, so the config is the last place that names both."""
    templates = {
        f"{side}_command_template": _resolve_side_details(args, side)[2] for side in ("baseline", "comparison")
    }
    workload_validation_mod.enforce_strict_plan_boundary_symmetry(
        workloads=workloads, comparability_mode=args.comparability, **templates
    )
    if not args.emit_shell:
        workload_validation_mod.enforce_host_backend_policy(workloads=workloads, **templates)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    args = config_support_defaults.apply_config_defaults(args)
    benchmark_policy = config_support_mod.load_benchmark_methodology_policy(
        args.benchmark_policy
    )
    workloads_path = Path(args.workloads)
    workloads = config_support_mod.load_workloads(
        workloads_path,
        args.workload_filter,
        include_noncomparable=bool(args.include_noncomparable_workloads),
        include_extended=bool(args.include_extended_workloads),
        workload_cohort=args.workload_cohort,
        selector=getattr(args, "selector", None),
    )
    if not workloads:
        raise ValueError("no workloads selected for run-config")
    _validate_workloads(args, workloads)

    output_timestamp = (
        output_paths.resolve_timestamp(args.timestamp)
        if args.timestamp_output
        else ""
    )
    run_group = output_paths.derive_bench_out_group(args.out)
    workspace = output_paths.with_timestamp(
        args.workspace,
        output_timestamp,
        enabled=args.timestamp_output,
        group=run_group,
    )
    timestamp = output_timestamp or output_paths.utc_timestamp_now()
    product, executor_id, template = _resolve_side_details(args, args.side)
    written = artifact_benchmarking_mod.run_product_bundle(
        product=product,
        display_name=product,
        executor_id=executor_id,
        template=template,
        workloads=workloads,
        iterations=args.iterations,
        warmup=args.warmup,
        workspace=workspace,
        workload_contract_path=workloads_path,
        gpu_memory_probe=args.resource_probe,
        resource_sample_ms=args.resource_sample_ms,
        resource_sample_target_count=args.resource_sample_target_count,
        required_timing_class=args.require_timing_class,
        comparability_mode=args.comparability,
        benchmark_policy=benchmark_policy,
        workload_cooldown_ms=args.workload_cooldown_ms,
        emit_shell=args.emit_shell,
        timestamp=timestamp,
        doe_compilation_bin=getattr(
            args,
            "doe_compilation_bin",
            "runtime/c/shader/bin/doe-compile-bench",
        ),
        tint_bin=getattr(
            args,
            "tint_bin",
            "bench/vendor/dawn/out/Release/tint",
        ),
        run_role=args.side,
    )
    for artifact_path in written:
        print(f"  {artifact_path}")
    print(f"\n{len(written)} run artifact(s) written under {workspace}/")
    return 0
