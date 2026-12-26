"""HTML rendering helpers for the benchmark visualization pipeline bundle."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from bench.lib import visual_report_theme


def artifact_link(
    *,
    page_path: str | Path,
    target_path: str,
    label: str | None = None,
) -> str:
    href = visual_report_theme.relative_href(page_path, target_path)
    target_label = label or Path(target_path).name
    return f"<a href='{href}'><code>{target_label}</code></a>"


def metric_class(value: Any) -> str:
    tone = visual_report_theme.delta_tone(value)
    if tone == "good":
        return "metric-positive"
    if tone == "bad":
        return "metric-negative"
    return "metric-neutral"
