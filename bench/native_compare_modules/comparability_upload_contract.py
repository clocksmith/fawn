"""Upload contract helpers for compare-lane comparability."""

from __future__ import annotations

from typing import Any


def is_dawn_writebuffer_upload_workload(workload: Any) -> bool:
    if workload.domain != "upload":
        return False
    return (
        "BufferUploadPerf.Run/" in workload.dawn_filter
        and "WriteBuffer" in workload.dawn_filter
    )


def validate_upload_apples_to_apples(
    workload: Any,
    *,
    comparability_mode: str,
) -> None:
    if workload.baseline_upload_submit_every < 1:
        raise ValueError(
            f"invalid workload {workload.id}: baselineUploadSubmitEvery must be >= 1"
        )
    if workload.comparison_upload_submit_every < 1:
        raise ValueError(
            f"invalid workload {workload.id}: comparisonUploadSubmitEvery must be >= 1"
        )
    if workload.baseline_command_repeat % workload.baseline_upload_submit_every != 0:
        raise ValueError(
            f"invalid workload {workload.id}: baselineCommandRepeat ({workload.baseline_command_repeat}) "
            f"must be divisible by baselineUploadSubmitEvery ({workload.baseline_upload_submit_every})"
        )
    if workload.comparison_command_repeat % workload.comparison_upload_submit_every != 0:
        raise ValueError(
            f"invalid workload {workload.id}: comparisonCommandRepeat ({workload.comparison_command_repeat}) "
            f"must be divisible by comparisonUploadSubmitEvery ({workload.comparison_upload_submit_every})"
        )

    if not is_dawn_writebuffer_upload_workload(workload):
        return

    if comparability_mode == "strict" and workload.baseline_upload_buffer_usage != "copy-dst":
        raise ValueError(
            "strict upload comparability requires baselineUploadBufferUsage=copy-dst "
            f"for Dawn WriteBuffer workload {workload.id}; got {workload.baseline_upload_buffer_usage}"
        )
