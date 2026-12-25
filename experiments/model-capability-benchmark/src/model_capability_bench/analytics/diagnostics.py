"""Versioned, public-safe case diagnostics. No new inference or changed scores."""
from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from math import isfinite
from typing import Any

SCHEMA_VERSION = "1"
SLA_SECONDS = (1, 2, 5, 10, 20, 30, 40, 60, 120, 240, 600)
SECONDARY = {"schema_valid_rate", "field_accuracy", "hallucinated_fields",
             "answerability_accuracy", "exact_match", "evidence_exact_match",
             "parse_valid", "confidence", "accuracy", "brier_correctness_component",
             "test_pass_rate", "syntax_valid", "runtime_error", "timeout",
             "evidence_supported", "evidence_precision", "evidence_recall",
             "oos_detected", "false_oos", "in_scope_label_correct"}


def number(value: Any, *, positive: bool = False) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (float, int)) or not isfinite(value):
        return None
    if value < 0 or (positive and value == 0):
        return None
    return float(value)


def tokens(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def inference_details(raw: Mapping[str, Any]) -> tuple[int | None, str | None]:
    """Accept reported counters only, never estimate reasoning from visible text."""
    metadata = raw.get("metadata")
    metadata = metadata if isinstance(metadata, Mapping) else {}
    response = raw.get("raw_output")
    response = response if isinstance(response, Mapping) else {}
    usage = response.get("usage")
    usage = usage if isinstance(usage, Mapping) else {}
    completion = usage.get("completion_tokens_details")
    completion = completion if isinstance(completion, Mapping) else {}
    reasoning = tokens(metadata.get("reasoning_tokens_reported"))
    if reasoning is None:
        reasoning = tokens(completion.get("reasoning_tokens"))
    output = tokens(raw.get("output_tokens"))
    if reasoning is not None and (output is None or reasoning > output):
        reasoning = None
    finish = metadata.get("finish_reason")
    choices = response.get("choices")
    if finish is None and isinstance(choices, list) and choices and isinstance(choices[0], Mapping):
        finish = choices[0].get("finish_reason")
    return reasoning, finish if finish in ("stop", "length", "tool_calls", "content_filter", "function_call") else None


def diagnostic_case(case: Mapping[str, Any], outcome: int, task_metrics: Mapping[str, Any] | None = None) -> dict:
    """Exclusive failure taxonomy. A legacy metric cannot credit invalid responses."""
    if case.get("error_kind") == "timeout":
        category = "timeout"
    elif case.get("finish_reason") == "length":
        category = "truncated"
    elif not case.get("inference_valid"):
        kind = case.get("error_kind")
        category = ("invalid_output" if kind == "invalid_response" else
                    "technical" if kind in {"configuration", "authentication", "transport", "provider", "unknown"}
                    else "unknown_failure")
    elif not case.get("evaluation_valid"):
        category = "invalid_output"
    elif outcome == 1:
        category = "correct"
    else:
        category = "wrong_answer"
    secondary = {}
    for key, value in (task_metrics or {}).items():
        if key not in SECONDARY:
            continue
        v = number(value)
        if v is not None and (key == "hallucinated_fields" or v <= 1):
            secondary[key] = v
    return {
        "secondary": secondary,
        "correct": int(category == "correct"),
        "category": category,
        "latency_ms": number(case.get("latency_ms"), positive=True),
        "output_tokens": tokens(case.get("output_tokens")),
        "reasoning_tokens": tokens(case.get("reasoning_tokens")),
        "difficulty": case.get("difficulty") or "unclassified",
        "dataset_id": case.get("dataset_id"),
        "case_family": case.get("family"),
        "challenge_type": case.get("challenge_type"),
    }


def summarize_cases(cases: list[dict]) -> dict:
    """Latest-attempt inference efficiency, never wall-clock or retry-inclusive."""
    n = len(cases)
    correct = sum(row["correct"] for row in cases)
    latency = [row["latency_ms"] for row in cases if row["latency_ms"] is not None]
    output = [row["output_tokens"] for row in cases if row["output_tokens"] is not None]
    reasoning = [row["reasoning_tokens"] for row in cases if row["reasoning_tokens"] is not None]
    total_ms = sum(latency) if n and len(latency) == n else None
    total_tokens = sum(output) if n and len(output) == n else None
    secondary = {}
    for key in sorted(SECONDARY - {"confidence"}):
        values = [row.get("secondary", {}).get(key) for row in cases]
        values = [v for v in values if v is not None]
        if values:
            secondary[key] = {"n": len(values), "mean": sum(values) / len(values)}
    # Confidence refers to top-label accuracy, not the coarser OOS binary outcome.
    scored = [(row["secondary"]["confidence"],row["secondary"]["accuracy"])
              for row in cases if row["category"] in {"correct","wrong_answer"}
              and all(key in row.get("secondary", {}) for key in ("confidence","accuracy"))]
    risk = []
    if scored:
        for threshold in (0, .5, .7, .8, .9, .95, 1):
            accepted = [value for confidence,value in scored if confidence >= threshold]
            risk.append({"threshold": threshold, "accepted": len(accepted),
                         "coverage": len(accepted)/n,
                         "risk": 1-sum(accepted)/len(accepted) if accepted else None})
    def quantile(p: float) -> float | None:
        if not latency:
            return None
        values = sorted(latency)
        i = (len(values)-1)*p
        lo = int(i)
        hi = min(lo+1,len(values)-1)
        return values[lo]+(values[hi]-values[lo])*(i-lo)
    return {
        "n": n, "correct": correct,
        "latency_p90_ms_observed": quantile(.9), "latency_p99_ms_observed": quantile(.99),
        "secondary_metrics": secondary, "risk_coverage": risk, "confidence_observed": len(scored),
        "error_counts": dict(Counter(row["category"] for row in cases)),
        "latency_observed": len(latency), "output_tokens_observed": len(output),
        "reasoning_tokens_observed": len(reasoning),
        "reasoning_tokens_mean_observed": sum(reasoning) / len(reasoning) if reasoning else None,
        "latency_total_ms": total_ms, "output_tokens_total": total_tokens,
        "correct_per_hour": correct * 3_600_000 / total_ms if total_ms else None,
        "seconds_per_correct": total_ms / (1000 * correct) if total_ms is not None and correct else None,
        "output_tokens_per_correct": total_tokens / correct if total_tokens is not None and correct else None,
        "sla": {str(limit): sum(row["correct"] and row["latency_ms"] is not None
                                and row["latency_ms"] <= limit * 1000 for row in cases) / n
                for limit in SLA_SECONDS} if n and len(latency) == n else {},
    }


def build_diagnostics(cells: list[dict]) -> dict:
    by_model: dict[str, list[dict]] = {}
    for cell in cells:
        by_model.setdefault(cell["model_signature"], []).extend(cell["cases"].values())
    return {
        "schema_version": SCHEMA_VERSION,
        "policy": "binary-comparison-metric-invalid-incorrect-latest-attempt-v1",
        "cells": cells,
        "models": [{"model_signature": model, **summarize_cases(rows)}
                   for model, rows in sorted(by_model.items())],
    }
