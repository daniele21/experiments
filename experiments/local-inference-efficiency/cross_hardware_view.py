"""Read-only bounded projection of new cross-hardware evidence for local explorer."""
from __future__ import annotations

import json
import math
from pathlib import Path
import re

import cross_hardware

ROOT = Path(__file__).resolve().parent
LIMIT = 2_000_000
RUN_ID = re.compile(r"[a-f0-9]{32}")
TIMELINE_FIELDS = (
    "elapsed_s", "host_available_bytes", "host_total_bytes", "swap_bytes",
    "native_pressure", "gpu_utilization_pct", "memory_controller_utilization_pct",
    "gpu_temperature_c", "reported_power_w", "sm_clock_mhz",
)
METRICS = (
    "first_content_s", "first_reasoning_s", "elapsed_s", "prompt_tokens",
    "completion_tokens", "completion_tokens_per_elapsed_second", "requests",
    "successful_requests", "failed_requests", "wave_elapsed_s", "requests_per_second",
    "aggregate_completion_tokens_per_second", "median_first_content_s",
    "median_request_elapsed_s", "max_request_elapsed_s", "sample_count",
    "sample_span_s", "power_covered_s", "power_coverage_fraction",
    "observed_interval_sensor_joules", "sample_window_sensor_joules",
    "sampled_peak_gpu_temperature_c", "sampled_peak_reported_power_w",
    "sampled_min_host_available_bytes", "sampled_peak_swap_bytes",
    "wave_sensor_joules_estimate", "sensor_joules_per_completion_token_estimate",
)


def numeric(value):
    return value if type(value) in (float, int) and math.isfinite(value) and value >= 0 else None


def project(report):
    if (report.get("schema") != cross_hardware.SCHEMA
            or not RUN_ID.fullmatch(str(report.get("run_id")))):
        raise ValueError("Invalid run")
    scope = report.get("scope")
    result = {"run_id": report["run_id"], "scope": scope, "identity_verified": False}
    if scope == "native_llama_bench_import":
        receipt = report["receipt"]
        if report.get("status") != "operator_reviewed_import" or receipt["arm"] not in ("metal", "cuda-gb10"):
            raise ValueError("Invalid native import")
        result.update(status="operator_reviewed_import", arm=receipt["arm"], engine="llama.cpp",
                      model=cross_hardware.safe_label(receipt["model"]),
                      quantization=cross_hardware.safe_label(receipt["quantization"]),
                      profile=cross_hardware.safe_label(receipt["profile"]))
        result["rows"] = [
            {key: numeric(row.get(key)) for key in ("n_prompt", "n_gen", "n_depth", "median_tps", "stdev_tps")}
            for row in report["rows"][:40]
        ]
    elif scope in ("device_timeline", "single_request_http_sse_diagnostic", "concurrent_http_sse_wave"):
        if report.get("status") not in ("observed", "failed", "blocked", "interrupted"):
            raise ValueError("Invalid status")
        result["status"] = report["status"]
        if scope == "concurrent_http_sse_wave":
            if report["arm"] not in ("metal", "cuda-gb10") or report["engine"] not in ("llama.cpp", "vLLM", "Korgis"):
                raise ValueError("Invalid deployment label")
            result.update(arm=report["arm"], engine=report["engine"],
                          model=cross_hardware.safe_label(report["model"]),
                          quantization=cross_hardware.safe_label(report["quantization"]) if report.get("quantization") else None,
                          clients=report["clients"] if report["clients"] in (1, 2, 4) else None)
        else:
            host = report.get("host", {})
            result["arm"] = {"Darwin": "macOS", "Linux": "Linux"}.get(host.get("system"), "unknown")
        metrics = report.get("metrics", {})
        result["metrics"] = {key: numeric(metrics.get(key)) for key in METRICS}
        result["telemetry_summary"] = {key: numeric(report.get("telemetry_summary", {}).get(key)) for key in METRICS}
        result["timeline"] = [{key: numeric(row.get(key)) for key in TIMELINE_FIELDS}
                              for row in report.get("timeline", [])[:301]]
    else:
        raise ValueError("Unknown evidence scope")
    return result


def reports(root=ROOT):
    directory = root / "results/cross-hardware"
    if directory.is_symlink() or directory.parent.is_symlink():
        return {"runs": [], "comparisons": []}
    native = []
    output = []
    for path in sorted(directory.glob("*.json"), key=lambda p: p.name, reverse=True)[:100]:
        try:
            if path.is_symlink() or not RUN_ID.fullmatch(path.stem) or path.stat().st_size > LIMIT:
                continue
            with path.open("rb") as handle:
                raw = handle.read(LIMIT + 1)
            if len(raw) > LIMIT:
                continue
            report = json.loads(raw)
            if not isinstance(report, dict) or report.get("run_id") != path.stem:
                continue
            item = project(report)
            output.append(item)
            if item["scope"] == "native_llama_bench_import":
                native.append(report)
        except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError):
            continue
    comparisons = []
    # Bounded pair matching; reuse the native matching contract, never rank raw imports.
    for metal in [r for r in native if r["receipt"]["arm"] == "metal"][:15]:
        for cuda in [r for r in native if r["receipt"]["arm"] == "cuda-gb10"][:15]:
            try:
                pair = cross_hardware.compare(metal, cuda)
                comparisons.append({
                    "model": cross_hardware.safe_label(pair["model"]),
                    "quantization": cross_hardware.safe_label(pair["quantization"]),
                    "metal_run_id": metal["run_id"], "cuda_run_id": cuda["run_id"],
                    "rows": [{key: numeric(row.get(key)) for key in
                              ("n_prompt", "n_gen", "n_depth", "metal_median_tps",
                               "cuda_median_tps", "cuda_over_metal")} for row in pair["rows"][:40]],
                    "status": "matched_operator_reviewed_screening",
                })
            except (ValueError, KeyError, TypeError, AttributeError, ZeroDivisionError, OverflowError):
                continue
            if len(comparisons) >= 30:
                return {"runs": output, "comparisons": comparisons}
    return {"runs": output, "comparisons": comparisons}
