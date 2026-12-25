"""Public evidence contract for the Advanced v1 cohort consumed by daniele21.github.io.

The website reads ``overview.comparison_scopes.advanced`` from the published
dashboard bundle. This module pins the fields it relies on and protects the
published cohort from silent regressions during publication. It validates the
existing canonical projection; it never recomputes scores.
"""

from __future__ import annotations

import math

CONTRACT_VERSION = "advanced-public-v1"
SCOPE = "advanced"

# Field -> allowed JSON types. ``None`` in the tuple means the value may be null
# (unknown/not applicable), which consumers must never read as zero.
NUM = (int, float)
MODEL_FIELDS: dict[str, tuple] = {
    "model_signature": (str,),
    "model_key": (str,),
    "family": (str, type(None)),
    "parameters_b": (*NUM, type(None)),
    "quantization": (str, type(None)),
    "runtime_key": (str,),
    "deployment": (str,),
    "configuration_id": (str, type(None)),
    "source_model_signature": (str, type(None)),
    "reasoning_budget": (int, type(None)),
    "requested_thinking": (str, type(None)),
    "sampling_policy": (str, type(None)),
    "overall_quality_score": NUM,
    "observed_case_count": (int,),
    "quality_coverage_complete": (bool,),
    "failure_count": (int,),
    "latency_p50_ms": (*NUM, type(None)),
    "latency_p95_ms": (*NUM, type(None)),
    "artifact_size_bytes": (*NUM, type(None)),
    "observed_quality_latency_pareto": (bool, type(None)),
    "current_run_ids": (list,),
    "latest_completed_at_utc": (str, type(None)),
    "execution_environment": (dict, type(None)),
}
CAPABILITY_FIELDS: dict[str, tuple] = {
    "model_signature": (str,),
    "capability_id": (str,),
    "benchmark_signature": (str,),
    "primary_metric": (str,),
    "normalized_quality_score": NUM,
    "observed_case_count": (int,),
    "failure_count": (int,),
    "latency_p50_ms": (*NUM, type(None)),
    "run_id": (str,),
}
# May be absent: size/parameters when not measured; configuration fields on
# legacy (non-derived) configurations, which use recorded sampling and no budget.
OPTIONAL_MODEL_FIELDS = frozenset({
    "parameters_b", "artifact_size_bytes", "configuration_id", "source_model_signature",
    "reasoning_budget", "requested_thinking", "sampling_policy",
})


def _typed(value, types: tuple) -> bool:
    # bool is an int subclass; never accept it for numeric fields.
    if isinstance(value, bool) and bool not in types:
        return False
    return isinstance(value, types)


def _score(value) -> bool:
    return isinstance(value, NUM) and not isinstance(value, bool) and math.isfinite(value) and 0 <= value <= 100


def _latency(value) -> bool:
    return value is None or (isinstance(value, NUM) and not isinstance(value, bool) and math.isfinite(value) and value > 0)


def advanced_scope(bundle: dict) -> dict | None:
    return bundle.get("overview", {}).get("comparison_scopes", {}).get(SCOPE)


def validate_advanced_contract(bundle: dict) -> list[str]:
    """Return contract violations of the published Advanced v1 scope (empty when valid)."""
    scope = advanced_scope(bundle)
    if not isinstance(scope, dict):
        return ["missing comparison scope 'advanced'"]
    problems: list[str] = []
    expected = scope.get("expected_cases")
    signatures = scope.get("benchmark_signatures")
    decision = scope.get("decision") or {}
    if not isinstance(expected, dict) or not expected or not all(
        isinstance(v, int) and not isinstance(v, bool) and v > 0 for v in expected.values()
    ):
        return ["expected_cases must map capabilities to positive counts"]
    if not isinstance(signatures, dict) or set(signatures) != set(expected):
        problems.append("benchmark_signatures must cover exactly the expected capabilities")
        signatures = signatures if isinstance(signatures, dict) else {}
    policy = decision.get("quality_policy") or {}
    if policy.get("coverage_requirement") != "complete":
        problems.append("quality_policy.coverage_requirement must be 'complete'")
    total = sum(expected.values())

    models = decision.get("model_summaries")
    caps = decision.get("capability_summaries")
    if not isinstance(models, list) or not isinstance(caps, list):
        return [*problems, "decision must list model_summaries and capability_summaries"]
    seen: set[str] = set()
    for row in models:
        sig = row.get("model_signature", "?")
        for name, types in MODEL_FIELDS.items():
            if name not in row:
                if name not in OPTIONAL_MODEL_FIELDS:
                    problems.append(f"{sig}: missing field {name}")
            elif not _typed(row[name], types):
                problems.append(f"{sig}: field {name} has type {type(row[name]).__name__}")
        if sig in seen:
            problems.append(f"{sig}: duplicate configuration")
        seen.add(sig)
        if not _score(row.get("overall_quality_score")):
            problems.append(f"{sig}: overall_quality_score must be finite within 0-100")
        if row.get("observed_case_count") != total:
            problems.append(f"{sig}: observed_case_count {row.get('observed_case_count')} != expected {total}")
        if row.get("quality_coverage_complete") is not True:
            problems.append(f"{sig}: incomplete quality coverage in the official cohort")
        for name in ("latency_p50_ms", "latency_p95_ms"):
            if not _latency(row.get(name)):
                problems.append(f"{sig}: {name} must be null or a positive finite number")
        if not row.get("current_run_ids"):
            problems.append(f"{sig}: current_run_ids must reference published runs")

    by_model: dict[str, dict[str, dict]] = {}
    for row in caps:
        sig, cap = row.get("model_signature", "?"), row.get("capability_id", "?")
        for name, types in CAPABILITY_FIELDS.items():
            if name not in row:
                problems.append(f"{sig}/{cap}: missing field {name}")
            elif not _typed(row[name], types):
                problems.append(f"{sig}/{cap}: field {name} has type {type(row[name]).__name__}")
        if cap in by_model.setdefault(sig, {}):
            problems.append(f"{sig}/{cap}: duplicate capability summary")
        by_model[sig][cap] = row
        if cap not in expected:
            problems.append(f"{sig}/{cap}: capability outside the scope")
            continue
        if not _score(row.get("normalized_quality_score")):
            problems.append(f"{sig}/{cap}: normalized_quality_score must be finite within 0-100")
        if row.get("observed_case_count") != expected[cap]:
            problems.append(f"{sig}/{cap}: observed_case_count {row.get('observed_case_count')} != expected {expected[cap]}")
        if signatures.get(cap) and row.get("benchmark_signature") != signatures[cap]:
            problems.append(f"{sig}/{cap}: benchmark_signature differs from the scope lineage")
        if not _latency(row.get("latency_p50_ms")):
            problems.append(f"{sig}/{cap}: latency_p50_ms must be null or a positive finite number")
    for sig in seen:
        missing = sorted(set(expected) - set(by_model.get(sig, {})))
        if missing:
            problems.append(f"{sig}: missing capability summaries {', '.join(missing)}")
        else:
            mean = sum(by_model[sig][c]["normalized_quality_score"] for c in expected) / len(expected)
            score = next(r["overall_quality_score"] for r in models if r.get("model_signature") == sig)
            if _score(score) and abs(mean - score) > 1e-6:
                problems.append(f"{sig}: overall score {score} is not the equal-weight capability mean {mean}")
    problems.extend(f"{sig}: capability summaries without a model summary" for sig in sorted(set(by_model) - seen))

    runs = bundle.get("runs", {})
    for row in models:
        for run_id in row.get("current_run_ids") or []:
            if run_id not in runs:
                problems.append(f"{row.get('model_signature')}: run {run_id} is not published")
    return problems


def advanced_scope_regressions(prior: dict, candidate: dict) -> list[str]:
    """Published Advanced configurations must not vanish, and unchanged runs must keep their scores."""
    old, new = advanced_scope(prior), advanced_scope(candidate)
    if not isinstance(old, dict):
        return []
    if not isinstance(new, dict):
        return ["comparison scope 'advanced' disappeared"]
    problems: list[str] = []
    if old.get("benchmark_signatures") != new.get("benchmark_signatures"):
        problems.append("advanced benchmark signatures changed")

    def index(scope):
        decision = scope.get("decision") or {}
        models = {r["model_signature"]: r for r in decision.get("model_summaries", []) if "model_signature" in r}
        caps = {(r.get("model_signature"), r.get("capability_id")): r.get("normalized_quality_score")
                for r in decision.get("capability_summaries", [])}
        return models, caps

    old_models, old_caps = index(old)
    new_models, new_caps = index(new)
    for sig, row in sorted(old_models.items()):
        current = new_models.get(sig)
        if current is None:
            problems.append(f"{row.get('model_key', sig)} ({sig}) left the published Advanced cohort")
            continue
        if sorted(row.get("current_run_ids") or []) != sorted(current.get("current_run_ids") or []):
            continue  # Superseded by newer runs: a score change is expected.
        if row.get("overall_quality_score") != current.get("overall_quality_score"):
            problems.append(f"{sig}: overall score changed without new runs")
        changed = sorted(cap for (model, cap), score in old_caps.items() if model == sig and new_caps.get((model, cap)) != score)
        if changed:
            problems.append(f"{sig}: capability scores changed without new runs ({', '.join(changed)})")
    return problems
