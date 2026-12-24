"""Metrics for the separate frozen coding cohort; never feed the Advanced v1 score."""

from __future__ import annotations

from collections import defaultdict
from statistics import mean, median

from .comparison_scope import wilson
from .decision_summary import _load_case_evidence
from .pareto import pareto_flags

CAPABILITY = "advanced-coding"
SIGNATURES = {
    "smoke": "sha256:benchmark:f689efc63ef13839107ea44d735b71188e22a174366088794e568023e300abba",
    "advanced": "sha256:benchmark:38890eac93a1845ae91ec0d00b1943c8232976b07144f361ceb8523de155fb61",
}
COUNTS = {"smoke": 12, "advanced": 60}
FAMILIES = {
    "code-generation": 20,
    "algorithmic-reasoning": 15,
    "bug-fixing": 15,
    "practical-programming": 10,
}
DIMENSIONS = (
    "design",
    "maintainability",
    "robustness",
    "requirements",
    "readability",
    "simplicity",
)


def summarize(row, cases, metrics):
    def value(case, metric):
        return metrics.get((case["run_id"], case["case_id"], int(case["attempt"]), metric))

    def values(metric):
        return [v for c in cases if (v := value(c, metric)) is not None]

    def average(metric):
        data = values(metric)
        return mean(data) if data else None

    n = len(cases)
    ids = [c["sample_id"] for c in cases]
    pass_values = values("pass_at_1")
    expected = COUNTS.get(row["profile"])
    canonical = SIGNATURES.get(row["profile"]) == row["benchmark_signature"]
    complete = (
        canonical
        and row.get("status") == "COMPLETED"
        and row.get("failure_count") == 0
        and row.get("sample_count") == expected == n == len(set(ids)) == len(pass_values)
        and all(v in (0, 1) for v in pass_values)
        and (row.get("experiment_kind") or "standard") == "standard"
        and not (row.get("generation_policy") or {}).get("mixed_generation")
    )
    success = int(sum(pass_values))
    reviewed = sum(values("judge_available"))
    eligible = sum(values("judge_eligible"))
    known = values("qualified_solution")
    families = {}
    for f in FAMILIES:
        f_values = [
            v for c in cases if c["family"] == f and (v := value(c, "pass_at_1")) is not None
        ]
        families[f] = {"n": len(f_values), "score": mean(f_values) if f_values else None}
    difficulties = {}
    for d in ("medium", "hard", "challenge"):
        d_vals = [
            v for c in cases if c["difficulty"] == d and (v := value(c, "pass_at_1")) is not None
        ]
        difficulties[d] = {"n": len(d_vals), "score": mean(d_vals) if d_vals else None}
    latency = [
        c["latency_ms"] for c in cases if c.get("latency_ms") is not None and c["latency_ms"] > 0
    ]
    resource = row.get("resource_summary") or {}
    return {
        "model_key": row["model_key"],
        "model_signature": row["model_signature"],
        "run_id": row["run_id"],
        "benchmark_signature": row["benchmark_signature"],
        "execution_signature": row["execution_signature"],
        "profile": row["profile"],
        "family": row.get("family"),
        "quantization": row.get("quantization"),
        "parameters_b": row.get("parameters_b"),
        "artifact_size_bytes": row.get("artifact_size_bytes"),
        "eligible": complete,
        "planned": expected,
        "evaluated": n,
        "technical_failures": row.get("failure_count"),
        "functional_score": mean(pass_values) if pass_values else None,
        "ci95": wilson(success, len(pass_values)),
        "engineering_score": None if canonical else average("engineering_score"),
        # The local-only canonical cohort has no subjective quality measurements.
        "qualified_rate": None,
        "qualified_known": len(known),
        "reviewed": int(reviewed),
        "judge_eligible": int(eligible),
        "test_pass_rate": average("test_pass_rate"),
        "syntax_valid_rate": average("syntax_valid"),
        "runtime_error_rate": average("runtime_error"),
        "timeout_rate": average("timeout"),
        "complexity": average("cyclomatic_complexity"),
        "code_lines": average("code_lines"),
        "static_risk_count": average("static_risk_count"),
        "judge_latency_mean_ms": average("judge_latency_ms"),
        "judge_input_tokens": sum(values("judge_input_tokens"))
        if values("judge_input_tokens")
        else None,
        "judge_output_tokens": sum(values("judge_output_tokens"))
        if values("judge_output_tokens")
        else None,
        "dimensions": {d: average("judge_" + d) for d in DIMENSIONS},
        "families": families,
        "difficulties": difficulties,
        "latency_p50_ms": median(latency) if latency else None,
        "peak_rss_bytes": resource.get("process_rss_bytes_peak"),
        "sample_ids": sorted(ids),
    }


def build_coding_insights(connection, current, advanced_scope):
    selected = [r for r in current if r["capability_id"] == CAPABILITY]
    cases, metrics = _load_case_evidence(connection, selected)
    index = defaultdict(list)
    for c in cases:
        index[(c["run_id"], c["model_signature"], c["benchmark_signature"])].append(c)
    rows = [
        summarize(r, index[(r["run_id"], r["model_signature"], r["benchmark_signature"])], metrics)
        for r in selected
    ]
    # Avoid comparisons where exact case identities differ despite similar lineage labels.
    for profile in COUNTS:
        cohort = [r for r in rows if r["profile"] == profile and r["eligible"]]
        if len({tuple(r["sample_ids"]) for r in cohort}) > 1:
            for r in cohort:
                r["eligible"] = False
        cohort = [r for r in cohort if r["eligible"]]
        for metric in ("latency_p50_ms", "peak_rss_bytes", "artifact_size_bytes"):
            flags = pareto_flags(cohort, x_key=metric, y_key="functional_score")
            for r in cohort:
                r["pareto_" + metric] = flags.get(r["model_signature"], False)
    maths = {
        r["model_signature"]: sum(r["outcomes"].values()) / len(r["outcomes"])
        for r in advanced_scope.get("binary_evidence", [])
        if r["capability_id"] == "advanced-mathematical-reasoning" and r.get("outcomes")
    }
    for row in rows:
        row.pop("sample_ids")
        row["advanced_math_score"] = maths.get(row["model_signature"])
    return {
        "schema_version": "1",
        "cohort": "coding-companion-functional-v2",
        "canonical_signatures": SIGNATURES,
        "judge_status": "deferred",
        "judge_model": None,
        "rubric": None,
        "qualified_threshold": None,
        "rows": rows,
    }
