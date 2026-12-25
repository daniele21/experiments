from __future__ import annotations

import copy
import json
from pathlib import Path

from model_capability_bench.analytics.public_contract import (
    MODEL_FIELDS,
    advanced_scope_regressions,
    validate_advanced_contract,
)

ROOT = Path(__file__).resolve().parents[1]
CAPS = {"cap-a": 2, "cap-b": 3}


def _model(sig, scores, run="run-1", **extra):
    row = {
        "model_signature": sig, "model_key": sig, "family": "fam", "parameters_b": 7, "quantization": "Q4",
        "runtime_key": "korgis-local", "deployment": "local", "overall_quality_score": sum(scores.values()) / len(scores),
        "observed_case_count": 5, "quality_coverage_complete": True, "failure_count": 0, "latency_p50_ms": 1200.0,
        "latency_p95_ms": 2400.0, "artifact_size_bytes": 10, "observed_quality_latency_pareto": True,
        "current_run_ids": [run], "latest_completed_at_utc": "2026-12-01T00:00:00+00:00",
        "execution_environment": {"cpu_model": "Apple M6"},
    }
    row.update(extra)
    return row


def _caps(sig, scores, run="run-1"):
    return [{"model_signature": sig, "capability_id": cap, "benchmark_signature": "sig-" + cap, "primary_metric": "accuracy",
             "normalized_quality_score": score, "observed_case_count": CAPS[cap], "failure_count": 0,
             "latency_p50_ms": 1000.0, "run_id": run} for cap, score in scores.items()]


def _bundle(models=None):
    models = models or {"m1": {"cap-a": 50.0, "cap-b": 100.0}, "m2": {"cap-a": 100.0, "cap-b": 100.0}}
    return {"runs": {"run-1": {}}, "overview": {"comparison_scopes": {"advanced": {
        "expected_cases": dict(CAPS), "benchmark_signatures": {c: "sig-" + c for c in CAPS},
        "decision": {
            "quality_policy": {"coverage_requirement": "complete"},
            "model_summaries": [_model(sig, s) for sig, s in models.items()],
            "capability_summaries": [row for sig, s in models.items() for row in _caps(sig, s)],
        },
    }}}}


def _scope(bundle):
    return bundle["overview"]["comparison_scopes"]["advanced"]["decision"]


def test_published_bundle_satisfies_the_advanced_contract():
    bundle = json.loads((ROOT / "results/published/dashboard-data.json").read_text())
    assert validate_advanced_contract(bundle) == []
    assert advanced_scope_regressions(bundle, bundle) == []


def test_valid_fixture_and_legacy_configuration_without_budget_fields():
    bundle = _bundle()
    assert validate_advanced_contract(bundle) == []
    # Legacy configurations omit configuration/budget fields entirely: absent is "not applicable".
    for row in _scope(bundle)["model_summaries"]:
        for name in ("configuration_id", "source_model_signature", "reasoning_budget", "sampling_policy"):
            row.pop(name, None)
    assert validate_advanced_contract(bundle) == []


def test_contract_rejects_missing_scope_fields_and_bad_numbers():
    assert validate_advanced_contract({"overview": {}}) == ["missing comparison scope 'advanced'"]
    cases = [
        (lambda d: d["model_summaries"][0].pop("latency_p50_ms"), "missing field latency_p50_ms"),
        (lambda d: d["model_summaries"][0].update(overall_quality_score=float("nan")), "finite within 0-100"),
        (lambda d: d["model_summaries"][0].update(overall_quality_score=True), "type bool"),
        (lambda d: d["model_summaries"][0].update(latency_p50_ms=0), "positive finite"),
        (lambda d: d["model_summaries"][0].update(observed_case_count=4), "!= expected 5"),
        (lambda d: d["model_summaries"][0].update(quality_coverage_complete=False), "incomplete quality coverage"),
        (lambda d: d["model_summaries"].append(copy.deepcopy(d["model_summaries"][0])), "duplicate configuration"),
        (lambda d: d["capability_summaries"].pop(0), "missing capability summaries cap-a"),
        (lambda d: d["capability_summaries"][0].update(benchmark_signature="other"), "differs from the scope lineage"),
        (lambda d: d["capability_summaries"][0].update(normalized_quality_score=101), "finite within 0-100"),
        (lambda d: d["capability_summaries"][0].update(normalized_quality_score=0.0), "equal-weight capability mean"),
        (lambda d: d["model_summaries"][0].update(current_run_ids=["unpublished"]), "is not published"),
    ]
    for mutate, message in cases:
        bundle = _bundle()
        mutate(_scope(bundle))
        problems = validate_advanced_contract(bundle)
        assert any(message in p for p in problems), (message, problems)


def test_null_measurements_stay_valid_and_are_not_zero():
    bundle = _bundle()
    _scope(bundle)["model_summaries"][0].update(latency_p50_ms=None, latency_p95_ms=None, artifact_size_bytes=None)
    assert validate_advanced_contract(bundle) == []


def test_contract_fields_cover_what_the_website_reads():
    assert {"overall_quality_score", "latency_p50_ms", "observed_case_count", "current_run_ids",
            "sampling_policy", "reasoning_budget", "execution_environment"} <= set(MODEL_FIELDS)


def test_regressions_block_vanished_configuration_and_silent_score_change():
    prior = _bundle()
    assert advanced_scope_regressions(prior, copy.deepcopy(prior)) == []

    dropped = copy.deepcopy(prior)
    _scope(dropped)["model_summaries"].pop(0)
    assert any("left the published Advanced cohort" in p for p in advanced_scope_regressions(prior, dropped))

    drift = copy.deepcopy(prior)
    _scope(drift)["model_summaries"][0]["overall_quality_score"] = 80.0
    _scope(drift)["capability_summaries"][0]["normalized_quality_score"] = 60.0
    problems = advanced_scope_regressions(prior, drift)
    assert any("overall score changed without new runs" in p for p in problems)
    assert any("capability scores changed without new runs (cap-a)" in p for p in problems)

    superseded = copy.deepcopy(drift)
    _scope(superseded)["model_summaries"][0]["current_run_ids"] = ["run-2"]
    assert advanced_scope_regressions(prior, superseded) == []

    relabelled = copy.deepcopy(prior)
    relabelled["overview"]["comparison_scopes"]["advanced"]["benchmark_signatures"]["cap-a"] = "new"
    assert "advanced benchmark signatures changed" in advanced_scope_regressions(prior, relabelled)

    gone = copy.deepcopy(prior)
    gone["overview"]["comparison_scopes"].pop("advanced")
    assert advanced_scope_regressions(prior, gone) == ["comparison scope 'advanced' disappeared"]
    assert advanced_scope_regressions({"overview": {}}, prior) == []
