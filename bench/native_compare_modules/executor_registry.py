"""Executor-id registry for benchmark runners.

Keeps executor identity explicit in config while preserving command-template
compatibility for the existing compare stack.
"""

from __future__ import annotations

from dataclasses import dataclass


# Dawn's library must come ahead of the build's own search path, and the run
# receipt records the file found there.
_DAWN_LINUX_ENV = "env LD_LIBRARY_PATH=bench/vendor/dawn/out/Release:$LD_LIBRARY_PATH "
_DAWN_DARWIN_ENV = "env DYLD_LIBRARY_PATH=bench/vendor/dawn/out/Release:$DYLD_LIBRARY_PATH "
_RUNTIME_CLI_DIRECTORY = "runtime/c/runtime-cli/bin/"


@dataclass(frozen=True)
class ExecutorSpec:
    executor_id: str
    command_template: str
    execution_boundary: str


_NODE_WEBGPU_PACKAGE_PREPARED_TEMPLATE = (
    "node bench/executors/run-node-webgpu-plan.js "
    "--provider node-webgpu --prepared-session --plan {plan} --trace-jsonl {trace_jsonl} "
    "--trace-meta {trace_meta} --workload {workload} "
    "--command-repeat {command_repeat}"
)

_DOE_NODE_WEBGPU_PREPARED_TEMPLATE = (
    "node bench/executors/run-node-webgpu-plan.js "
    "--provider doe --prepared-session --plan {plan} --trace-jsonl {trace_jsonl} "
    "--trace-meta {trace_meta} --workload {workload} "
    "--command-repeat {command_repeat}"
)

_DOE_NODE_WEBGPU_PREPARED_NO_DISPATCH_PREWARM_TEMPLATE = (
    "node bench/executors/run-node-webgpu-plan.js "
    "--provider doe --prepared-session --skip-dispatch-prewarm "
    "--plan {plan} --trace-jsonl {trace_jsonl} "
    "--trace-meta {trace_meta} --workload {workload} "
    "--command-repeat {command_repeat}"
)

_DOE_NODE_NATIVE_DIRECT_PREPARED_TEMPLATE = (
    "node bench/executors/run-node-webgpu-plan.js "
    "--provider doe-direct --prepared-session --plan {plan} "
    "--trace-jsonl {trace_jsonl} --trace-meta {trace_meta} "
    "--workload {workload} --command-repeat {command_repeat}"
)

_BUN_WEBGPU_PACKAGE_PREPARED_TEMPLATE = (
    "bun bench/executors/run-bun-webgpu-plan.js "
    "--provider bun-webgpu --prepared-session --plan {plan} --trace-jsonl {trace_jsonl} "
    "--trace-meta {trace_meta} --workload {workload} "
    "--command-repeat {command_repeat}"
)

_DOE_BUN_PACKAGE_PREPARED_TEMPLATE = (
    "bun bench/executors/run-bun-webgpu-plan.js "
    "--provider doe --prepared-session --plan {plan} --trace-jsonl {trace_jsonl} "
    "--trace-meta {trace_meta} --workload {workload} "
    "--command-repeat {command_repeat}"
)

_DOE_BUN_PACKAGE_FFI_PREPARED_TEMPLATE = (
    "bun bench/executors/run-bun-webgpu-plan.js "
    "--provider doe-ffi --prepared-session --plan {plan} --trace-jsonl {trace_jsonl} "
    "--trace-meta {trace_meta} --workload {workload} "
    "--command-repeat {command_repeat}"
)

_DENO_WEBGPU_PACKAGE_PREPARED_TEMPLATE = (
    "npx --yes deno run --unstable-webgpu --allow-all "
    "bench/executors/run-deno-webgpu-plan.js "
    "--provider deno-webgpu --prepared-session --plan {plan} "
    "--trace-jsonl {trace_jsonl} --trace-meta {trace_meta} --workload {workload} "
    "--command-repeat {command_repeat}"
)

_DOE_DENO_PACKAGE_PREPARED_TEMPLATE = (
    "npx --yes deno run --unstable-webgpu --allow-all "
    "bench/executors/run-deno-webgpu-plan.js "
    "--provider doe --prepared-session --plan {plan} --trace-jsonl {trace_jsonl} "
    "--trace-meta {trace_meta} --workload {workload} "
    "--command-repeat {command_repeat}"
)

def _commands_spec(executor_id: str, binary: str, environment: str = "") -> ExecutorSpec:
    return ExecutorSpec(
        executor_id=executor_id,
        command_template=(
            f"{environment}{_RUNTIME_CLI_DIRECTORY}{binary} "
            "--commands {commands} --quirks {quirks} "
            "--vendor {vendor} --api {api} --family {family} --driver {driver} "
            "--backend native --execute --trace --queue-sync-mode {queue_sync_mode} "
            "--upload-buffer-usage {upload_buffer_usage} --upload-submit-every {upload_submit_every} "
            "--trace-jsonl {trace_jsonl} --trace-meta {trace_meta} --gpu-timestamp-mode off "
            "--kernel-root bench/kernels {extra_args}"
        ),
        execution_boundary="commands",
    )


def _plan_spec(executor_id: str, binary: str, environment: str = "") -> ExecutorSpec:
    return ExecutorSpec(
        executor_id=executor_id,
        command_template=(
            f"{environment}{_RUNTIME_CLI_DIRECTORY}{binary} --plan {{plan}} "
            "--trace-jsonl {trace_jsonl} --trace-meta {trace_meta} --workload {workload} "
            "--vendor {vendor} --api {api} --family {family} --driver {driver} "
            "--queue-sync-mode {queue_sync_mode} --upload-buffer-usage {upload_buffer_usage} "
            "--upload-submit-every {upload_submit_every} --gpu-timestamp-mode off {extra_args}"
        ),
        execution_boundary="plan",
    )


def _resident_buffer_load_template(command_template: str) -> str:
    return f"{command_template} --resident-buffer-loads"


def _vulkan_pipeline_cache_template(command_template: str) -> str:
    return f"env DOE_PIPELINE_CACHE_DIR={{pipeline_cache_dir}} {command_template}"


_REGISTRY: dict[str, ExecutorSpec] = {
    # The runtime CLI (runtime/c/runtime-cli) linked against Doe and against
    # Dawn. Each trace carries its own executionBackend from
    # config/doe-runtime-providers.json. Without a cache directory neither
    # keeps a pipeline cache on disk, so these lanes are cold on both sides.
    **{
        spec.executor_id: spec
        for spec in (
            _commands_spec("doe_c_direct_vulkan", "doe-c-runtime"),
            _commands_spec("doe_c_direct_metal", "doe-c-runtime"),
            _commands_spec("doe_c_direct_d3d12", "doe-c-runtime.exe"),
            _commands_spec("dawn_direct_vulkan", "dawn-c-runtime", _DAWN_LINUX_ENV),
            _commands_spec("dawn_c_direct_metal", "dawn-c-runtime", _DAWN_DARWIN_ENV),
            _commands_spec("dawn_c_direct_d3d12", "dawn-c-runtime.exe"),
            _plan_spec("doe_c_direct_plan_vulkan", "doe-c-runtime"),
            _plan_spec("doe_c_direct_plan_metal", "doe-c-runtime"),
            _plan_spec("doe_c_direct_plan_d3d12", "doe-c-runtime.exe"),
            _plan_spec("dawn_direct_plan_vulkan", "dawn-c-runtime", _DAWN_LINUX_ENV),
            _plan_spec("dawn_c_direct_plan_metal", "dawn-c-runtime", _DAWN_DARWIN_ENV),
        )
    },
    # Doe-versus-Doe cache diagnostics only, see
    # bench/docs/metal-pipeline-cache-policy.md.
    "doe_c_direct_metal_cache": ExecutorSpec(
        executor_id="doe_c_direct_metal_cache",
        command_template=(
            _commands_spec("doe_c_direct_metal_cache", "doe-c-runtime").command_template
            + " --pipeline-cache-dir {pipeline_cache_dir}"
        ),
        execution_boundary="commands",
    ),
    "ort_native_doe_ep": ExecutorSpec(
        executor_id="ort_native_doe_ep",
        command_template=(
            "python3 bench/executors/run-native-ort-ep-bench.py "
            "--scenario {commands} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="commands",
    ),
    "ort_native_webgpu_incumbent": ExecutorSpec(
        executor_id="ort_native_webgpu_incumbent",
        command_template=(
            "python3 bench/executors/run-native-ort-incumbent-bench.py "
            "--scenario {commands} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="commands",
    ),
    "node_webgpu_package": ExecutorSpec(
        executor_id="node_webgpu_package",
        command_template=(
            "node bench/executors/run-node-webgpu-plan.js "
            "--provider node-webgpu --plan {plan} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="plan",
    ),
    "doe_node_webgpu": ExecutorSpec(
        executor_id="doe_node_webgpu",
        command_template=(
            "node bench/executors/run-node-webgpu-plan.js "
            "--provider doe --plan {plan} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="plan",
    ),
    "doe_node_native_direct": ExecutorSpec(
        executor_id="doe_node_native_direct",
        command_template=(
            "node bench/executors/run-node-webgpu-plan.js "
            "--provider doe-direct --plan {plan} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="plan",
    ),
    "node_webgpu_package_prepared": ExecutorSpec(
        executor_id="node_webgpu_package_prepared",
        command_template=_NODE_WEBGPU_PACKAGE_PREPARED_TEMPLATE,
        execution_boundary="plan",
    ),
    "node_webgpu_package_prepared_resident_buffer_loads": ExecutorSpec(
        executor_id="node_webgpu_package_prepared_resident_buffer_loads",
        command_template=_resident_buffer_load_template(
            _NODE_WEBGPU_PACKAGE_PREPARED_TEMPLATE
        ),
        execution_boundary="plan",
    ),
    "doe_node_webgpu_prepared": ExecutorSpec(
        executor_id="doe_node_webgpu_prepared",
        command_template=_DOE_NODE_WEBGPU_PREPARED_TEMPLATE,
        execution_boundary="plan",
    ),
    "doe_node_webgpu_prepared_no_dispatch_prewarm": ExecutorSpec(
        executor_id="doe_node_webgpu_prepared_no_dispatch_prewarm",
        command_template=_DOE_NODE_WEBGPU_PREPARED_NO_DISPATCH_PREWARM_TEMPLATE,
        execution_boundary="plan",
    ),
    "doe_node_webgpu_prepared_resident_buffer_loads": ExecutorSpec(
        executor_id="doe_node_webgpu_prepared_resident_buffer_loads",
        command_template=_resident_buffer_load_template(
            _DOE_NODE_WEBGPU_PREPARED_TEMPLATE
        ),
        execution_boundary="plan",
    ),
    "doe_node_webgpu_prepared_resident_buffer_loads_vulkan_cache": ExecutorSpec(
        executor_id="doe_node_webgpu_prepared_resident_buffer_loads_vulkan_cache",
        command_template=_vulkan_pipeline_cache_template(
            _resident_buffer_load_template(_DOE_NODE_WEBGPU_PREPARED_TEMPLATE)
        ),
        execution_boundary="plan",
    ),
    "doe_node_native_direct_prepared": ExecutorSpec(
        executor_id="doe_node_native_direct_prepared",
        command_template=_DOE_NODE_NATIVE_DIRECT_PREPARED_TEMPLATE,
        execution_boundary="plan",
    ),
    "doe_node_native_direct_prepared_resident_buffer_loads": ExecutorSpec(
        executor_id="doe_node_native_direct_prepared_resident_buffer_loads",
        command_template=_resident_buffer_load_template(
            _DOE_NODE_NATIVE_DIRECT_PREPARED_TEMPLATE
        ),
        execution_boundary="plan",
    ),
    "bun_webgpu_package": ExecutorSpec(
        executor_id="bun_webgpu_package",
        command_template=(
            "bun bench/executors/run-bun-webgpu-plan.js "
            "--provider bun-webgpu --plan {plan} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="plan",
    ),
    "doe_bun_package": ExecutorSpec(
        executor_id="doe_bun_package",
        command_template=(
            "bun bench/executors/run-bun-webgpu-plan.js "
            "--provider doe --plan {plan} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="plan",
    ),
    "doe_bun_package_ffi": ExecutorSpec(
        executor_id="doe_bun_package_ffi",
        command_template=(
            "bun bench/executors/run-bun-webgpu-plan.js "
            "--provider doe-ffi --plan {plan} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="plan",
    ),
    "deno_webgpu_package": ExecutorSpec(
        executor_id="deno_webgpu_package",
        command_template=(
            "npx --yes deno run --unstable-webgpu --allow-all "
            "bench/executors/run-deno-webgpu-plan.js "
            "--provider deno-webgpu --plan {plan} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="plan",
    ),
    "doe_deno_package": ExecutorSpec(
        executor_id="doe_deno_package",
        command_template=(
            "npx --yes deno run --unstable-webgpu --allow-all "
            "bench/executors/run-deno-webgpu-plan.js "
            "--provider doe --plan {plan} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="plan",
    ),
    "deno_webgpu_package_prepared": ExecutorSpec(
        executor_id="deno_webgpu_package_prepared",
        command_template=_DENO_WEBGPU_PACKAGE_PREPARED_TEMPLATE,
        execution_boundary="plan",
    ),
    "doe_deno_package_prepared": ExecutorSpec(
        executor_id="doe_deno_package_prepared",
        command_template=_DOE_DENO_PACKAGE_PREPARED_TEMPLATE,
        execution_boundary="plan",
    ),
    "bun_webgpu_package_prepared": ExecutorSpec(
        executor_id="bun_webgpu_package_prepared",
        command_template=_BUN_WEBGPU_PACKAGE_PREPARED_TEMPLATE,
        execution_boundary="plan",
    ),
    "bun_webgpu_package_prepared_resident_buffer_loads": ExecutorSpec(
        executor_id="bun_webgpu_package_prepared_resident_buffer_loads",
        command_template=_resident_buffer_load_template(
            _BUN_WEBGPU_PACKAGE_PREPARED_TEMPLATE
        ),
        execution_boundary="plan",
    ),
    "doe_bun_package_prepared": ExecutorSpec(
        executor_id="doe_bun_package_prepared",
        command_template=_DOE_BUN_PACKAGE_PREPARED_TEMPLATE,
        execution_boundary="plan",
    ),
    "doe_bun_package_ffi_prepared": ExecutorSpec(
        executor_id="doe_bun_package_ffi_prepared",
        command_template=_DOE_BUN_PACKAGE_FFI_PREPARED_TEMPLATE,
        execution_boundary="plan",
    ),
    "doe_bun_package_prepared_resident_buffer_loads": ExecutorSpec(
        executor_id="doe_bun_package_prepared_resident_buffer_loads",
        command_template=_resident_buffer_load_template(
            _DOE_BUN_PACKAGE_PREPARED_TEMPLATE
        ),
        execution_boundary="plan",
    ),
    "doe_bun_package_prepared_resident_buffer_loads_vulkan_cache": ExecutorSpec(
        executor_id="doe_bun_package_prepared_resident_buffer_loads_vulkan_cache",
        command_template=_vulkan_pipeline_cache_template(
            _resident_buffer_load_template(_DOE_BUN_PACKAGE_PREPARED_TEMPLATE)
        ),
        execution_boundary="plan",
    ),
    "doe_bun_package_ffi_prepared_resident_buffer_loads": ExecutorSpec(
        executor_id="doe_bun_package_ffi_prepared_resident_buffer_loads",
        command_template=_resident_buffer_load_template(
            _DOE_BUN_PACKAGE_FFI_PREPARED_TEMPLATE
        ),
        execution_boundary="plan",
    ),
    'tjs_ort_node_doe': ExecutorSpec(
        executor_id='tjs_ort_node_doe',
        command_template=(
            'node bench/executors/run-node-tjs-ort-webgpu.js '
            '--provider doe '
            '--scenario {commands} --trace-jsonl {trace_jsonl} '
            '--trace-meta {trace_meta} --workload {workload}'
        ),
        execution_boundary='commands',
    ),
    'tjs_ort_node_webgpu_package': ExecutorSpec(
        executor_id='tjs_ort_node_webgpu_package',
        command_template=(
            'node bench/executors/run-node-tjs-ort-webgpu.js '
            '--provider node-webgpu '
            '--scenario {commands} --trace-jsonl {trace_jsonl} '
            '--trace-meta {trace_meta} --workload {workload}'
        ),
        execution_boundary='commands',
    ),
    'tjs_ort_bun_doe': ExecutorSpec(
        executor_id='tjs_ort_bun_doe',
        command_template=(
            'bun bench/executors/run-bun-tjs-ort-webgpu.js '
            '--provider doe '
            '--scenario {commands} --trace-jsonl {trace_jsonl} '
            '--trace-meta {trace_meta} --workload {workload}'
        ),
        execution_boundary='commands',
    ),
    'tjs_ort_bun_webgpu_package': ExecutorSpec(
        executor_id='tjs_ort_bun_webgpu_package',
        command_template=(
            'bun bench/executors/run-bun-tjs-ort-webgpu.js '
            '--provider bun-webgpu '
            '--scenario {commands} --trace-jsonl {trace_jsonl} '
            '--trace-meta {trace_meta} --workload {workload}'
        ),
        execution_boundary='commands',
    ),
    "browser_ort_webgpu_dawn": ExecutorSpec(
        executor_id="browser_ort_webgpu_dawn",
        command_template=(
            "python3 bench/executors/run-browser-ort-bench.py "
            "--mode dawn --scenario {commands} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="commands",
    ),
    "browser_ort_webgpu_doe": ExecutorSpec(
        executor_id="browser_ort_webgpu_doe",
        command_template=(
            "python3 bench/executors/run-browser-ort-bench.py "
            "--mode doe --scenario {commands} --trace-jsonl {trace_jsonl} "
            "--trace-meta {trace_meta} --workload {workload}"
        ),
        execution_boundary="commands",
    ),
    'doppler_node_doe': ExecutorSpec(
        executor_id='doppler_node_doe',
        command_template=(
            'node bench/executors/run-node-doppler-ort-bench.js '
            '--provider doe '
            '--scenario {commands} --trace-jsonl {trace_jsonl} '
            '--trace-meta {trace_meta} --workload {workload}'
        ),
        execution_boundary='commands',
    ),
    'doppler_node_webgpu': ExecutorSpec(
        executor_id='doppler_node_webgpu',
        command_template=(
            'node bench/executors/run-node-doppler-ort-bench.js '
            '--provider node-webgpu '
            '--scenario {commands} --trace-jsonl {trace_jsonl} '
            '--trace-meta {trace_meta} --workload {workload}'
        ),
        execution_boundary='commands',
    ),
}


# Release scoreboard: one Node harness per row family, run once per provider
# with the backend enforced on the adapter (see bench/executors/release-scoreboard).
_RELEASE_SCOREBOARD_SCRIPTS = {
    "doppler": "bench/executors/release-scoreboard/doppler-generation.js",
    "draw": "bench/executors/release-scoreboard/draw-overhead.js",
    "three": "bench/executors/release-scoreboard/three-scene.js",
}
for _lane, _script in _RELEASE_SCOREBOARD_SCRIPTS.items():
    for _provider in ("doe", "dawn"):
        for _backend in ("metal", "vulkan", "d3d12"):
            _executor_id = f"release_scoreboard_{_lane}_{_provider}_{_backend}"
            _REGISTRY[_executor_id] = ExecutorSpec(
                executor_id=_executor_id,
                command_template=(
                    f"node {_script} --provider {_provider} --backend {_backend} "
                    "--scenario {commands} --trace-jsonl {trace_jsonl} "
                    "--trace-meta {trace_meta} --workload {workload}"
                ),
                execution_boundary="commands",
            )


def resolve_executor_command_template(executor_id: str) -> str:
    normalized = executor_id.strip()
    if not normalized:
        return ""
    try:
        return _REGISTRY[normalized].command_template
    except KeyError as exc:
        known = ", ".join(sorted(_REGISTRY))
        raise ValueError(
            f"unknown executor id {executor_id!r}; expected one of [{known}]"
        ) from exc


def resolve_executor_boundary(executor_id: str) -> str:
    normalized = executor_id.strip()
    if not normalized:
        return ""
    try:
        return _REGISTRY[normalized].execution_boundary
    except KeyError as exc:
        known = ", ".join(sorted(_REGISTRY))
        raise ValueError(
            f"unknown executor id {executor_id!r}; expected one of [{known}]"
        ) from exc
