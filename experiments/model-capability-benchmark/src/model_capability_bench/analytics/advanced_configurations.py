"""Read-only admission of reviewed publisher configurations to Advanced v1.

The comparison identity and aligned task lineage are *derived* keys. Original
model, benchmark, execution and run identities are kept in archive evidence.
"""
from __future__ import annotations

import hashlib
import json
import math
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

QWEN_MODEL = "qwen3.8-27b-ud-q4km-compare-on"
REQUIRED_BUDGETS = (64, 128, 256, 512)
ROOT = Path(__file__).resolve().parents[3]
MAX_OUTPUT_TOKENS = 2048


def comparison_identity(model_signature: str, configuration_id: str) -> str:
    payload = json.dumps([model_signature, configuration_id], separators=(",", ":"))
    return "sha256:configuration:" + hashlib.sha256(payload.encode()).hexdigest()


def verified_card(row: dict, root: Path = ROOT) -> dict | None:
    """Authenticate recorded card, inference configuration and immutable identity.

    Standard publisher runs and reasoning-budget sweeps use different producer
    configuration IDs. Never align arbitrary sensitivity or runtime overrides.
    """
    from model_capability_bench.model_card_sampling import (
        card_configuration_id,
        matches_reviewed_card,
    )

    kind, sweep = row.get("experiment_kind"), row.get("sweep_id")
    if (kind, sweep) not in {("standard", None), ("sensitivity", "reasoning-budget")}:
        return None
    try:
        provenance = json.loads(row["sampling_json"])
        inference = json.loads(row["inference_json"])
        runtime = json.loads(row["runtime_json"])
        if not matches_reviewed_card(root, row["model_key"], provenance) or runtime != {}:
            return None
        profile = provenance["model_card_profile"]
        settings = profile["settings"]
        expected = dict(settings)
        if "max_output_tokens" in inference:
            if type(inference["max_output_tokens"]) is not int or inference["max_output_tokens"] != MAX_OUTPUT_TOKENS:
                return None
            expected["max_output_tokens"] = MAX_OUTPUT_TOKENS
        budget = None
        identity_metadata = provenance
        if kind == "sensitivity":
            budget = inference["reasoning_budget"]
            if type(budget) is not int or not 0 < budget < MAX_OUTPUT_TOKENS:
                return None
            expected["reasoning_budget"] = budget
            identity_metadata = {**provenance, "runtime": runtime, "sweep_id": sweep}
        if (inference != expected or row["configuration_id"] !=
                card_configuration_id(inference, identity_metadata)):
            return None
    except (KeyError, ValueError, TypeError, AttributeError):
        return None
    source = row["model_signature"]
    return {
        "model_signature": comparison_identity(source, row["configuration_id"]),
        "source_model_signature": source,
        "configuration_id": row["configuration_id"],
        "source_run_id": row["run_id"],
        "run_group": row["run_group"],
        "sampling_policy": "model-card",
        "model_card_profile": profile,
        "reasoning_budget": budget,
        "inference_config": inference,
    }


def align_run(rows: list[dict], identity: dict, expected: dict, canonical: dict) -> list[dict]:
    """Accept an entire run, never stitch capabilities from different sweeps."""
    if len(rows) != len(canonical) or {r["capability_id"] for r in rows} != set(canonical):
        return []
    aligned = []
    for row in rows:
        cap = row["capability_id"]
        target = expected[cap]
        if (
            row["run_id"] != identity["source_run_id"]
            or row["model_signature"] != identity["source_model_signature"]
            or row["status"] != "COMPLETED"
            or row["sample_count"] != len(target["sample_ids"])
            or row["failure_count"] != 0
            or row["primary_value"] is None
            or row["primary_metric"] != target["primary_metric"]
            or row["benchmark_signature"] != target["signature"]
        ):
            return []
        aligned.append({
            **row, **identity,
            "source_benchmark_signature": row["benchmark_signature"],
            # Only for analysis after authenticating the original generation-specific
            # signature against the pinned task/dataset lineage.
            "benchmark_signature": canonical[cap],
            "expected_sample_ids": target["sample_ids"],
            "requested_thinking": (f'budget-{identity["reasoning_budget"]}'
                                   if identity["reasoning_budget"] is not None else None),
        })
    return aligned


def _signature_catalog(suite: Any, inference_configs: list[tuple[str, dict]], canonical: dict) -> dict:
    from model_capability_bench.observability import benchmark_signature
    from model_capability_bench.runner.capability_data import load_capability_datasets
    from model_capability_bench.runner.contracts import RunnerConfig
    from model_capability_bench.runner.engine import _configured_generation

    result = {}
    if suite.suite.suite_id != "capability-advanced" or suite.suite.version not in {"1", "2"}:
        return result
    profile = suite.suite.default_profile
    with TemporaryDirectory(prefix="mcb-aligned-advanced-") as tmp:
        loaded = {}
        for cap in suite.resolved_capabilities:
            cid = cap.spec.capability_id
            task = suite.tasks.get(cap.spec.task_id)
            ds = load_capability_datasets(
                suite=suite, capability=cap, profile=suite.profiles[profile],
                profile_id=profile, cache_dir=Path(tmp), seed=42, cache={},
            )
            args = {"suite_id": suite.suite.suite_id, "suite_version": suite.suite.version,
                    "capability": cap, "task": task, "loaded_datasets": ds,
                    "profile_id": profile, "seed": 42}
            # Refuse to align a changed dataset, prompt, task or scoring protocol.
            if benchmark_signature(**args, generation=suite.suite.generation) != canonical.get(cid):
                return {}
            sample_ids = {(did, sample.sample_id) for did, data in ds.items()
                          for sample in data.samples}
            loaded[cid] = (args, sample_ids, next(m.name for m in cap.spec.metrics if m.primary))
        if set(loaded) != set(canonical):
            return {}
        for model_key, config in inference_configs:
            key = (model_key, json.dumps(config, sort_keys=True))
            if key in result:
                continue
            generation = _configured_generation(
                suite.suite.generation,
                RunnerConfig(run_group="alignment", profile=profile,
                             model_keys=(model_key,), seed=42, inference_config=config),
            )
            result[key] = {
                cid: {"signature": benchmark_signature(**args, generation=generation),
                      "sample_ids": ids, "primary_metric": metric}
                for cid, (args, ids, metric) in loaded.items()
            }
    return result


def reviewed_advanced_rows(connection: Any, canonical: dict, *, suite_name: str = "advanced") -> list[dict]:
    from .decision_summary import _rows

    if not connection.execute(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_name = 'run_sampling_metadata'"
    ).fetchone()[0]:
        return []
    version = "2" if suite_name == "advanced-v2" else "1"
    rows = _rows(connection, """
        SELECT b.*, r.run_group, r.git_commit, rc.configuration_id, rc.sweep_id,
               rc.experiment_kind, rc.inference_json, rc.runtime_json, s.sampling_json,
               m.model_id, m.effective_model_id, m.runtime_key, m.provider_key,
               m.deployment, m.quantization, m.artifact_format, m.family,
               m.parameters_b, m.artifact_size_bytes
        FROM benchmark_cells b
        JOIN runs r ON r.run_id = b.run_id
        JOIN run_configurations rc ON rc.run_id = b.run_id
        JOIN run_sampling_metadata s ON s.run_id = b.run_id
        JOIN models m ON m.run_id = b.run_id AND m.model_key = b.model_key
        WHERE r.status = 'COMPLETED' AND r.integrity_state = 'VALID'
          AND r.suite_id = 'capability-advanced' AND r.suite_version = ?
          AND r.profile = ? AND r.seed = 42 AND b.profile = ?
          AND ((rc.experiment_kind = 'standard' AND rc.sweep_id IS NULL)
            OR (rc.experiment_kind = 'sensitivity' AND rc.sweep_id = 'reasoning-budget'))
        ORDER BY r.completed_at_utc DESC, b.run_id DESC, b.capability_id
    """, [version, suite_name, suite_name])
    by_run = defaultdict(list)
    for row in rows:
        by_run[row["run_id"]].append(row)
    reviewed = [(group, identity) for group in by_run.values()
                if (identity := verified_card(group[0])) is not None]
    if not reviewed:
        return []
    from model_capability_bench.suite import load_capability_suite

    suite = load_capability_suite(ROOT, suite_name=suite_name)
    catalog = _signature_catalog(suite, [(group[0]["model_key"], i["inference_config"])
                                        for group, i in reviewed], canonical)
    selected = {}
    for group, identity in reviewed:
        key = (group[0]["model_key"], json.dumps(identity["inference_config"], sort_keys=True))
        if key not in catalog or identity["model_signature"] in selected:
            continue
        aligned = align_run(group, identity, catalog[key], canonical)
        if aligned:
            selected[identity["model_signature"]] = aligned
    aligned = [row for group in selected.values() for row in group]
    if not aligned:
        return []
    # Resource telemetry must come from the same run/capability, not CURRENT.
    run_ids = sorted({row["run_id"] for row in aligned})
    placeholders = ", ".join("?" for _ in run_ids)
    resources = _rows(connection, f"""
        SELECT run_id, model_key, capability_id,
               CASE WHEN COUNT(DISTINCT source)=1 THEN MAX(source) ELSE 'mixed' END AS source,
               CASE WHEN COUNT(DISTINCT scope)=1 THEN MAX(scope) ELSE 'mixed' END AS scope,
               SUM(sample_count) AS sample_count,
               AVG(process_cpu_percent_avg) AS process_cpu_percent_avg,
               AVG(process_rss_bytes_avg) AS process_rss_bytes_avg,
               MAX(process_rss_bytes_peak) AS process_rss_bytes_peak,
               MIN(system_available_memory_bytes_min) AS system_available_memory_bytes_min,
               MAX(accelerator_memory_bytes_peak) AS accelerator_memory_bytes_peak,
               SUM(sampling_error_count) AS sampling_error_count
        FROM resource_summaries WHERE run_id IN ({placeholders})
        GROUP BY run_id, model_key, capability_id
    """, run_ids)
    by_cell = {(r["run_id"], r["model_key"], r["capability_id"]): r for r in resources}
    for row in aligned:
        row["resource_summary"] = by_cell.get((row["run_id"], row["model_key"], row["capability_id"]))
        row["generation_policy"] = row["inference_config"]
    return aligned


def campaign_coverage(bundle: dict, campaign: str, *, model_key: str = QWEN_MODEL,
                      budgets: tuple[int, ...] = REQUIRED_BUDGETS) -> dict:
    """Require each requested aligned budget from one campaign and exact model."""
    if not budgets or len(set(budgets)) != len(budgets) or any(
            type(b) is not int or not 0 < b < MAX_OUTPUT_TOKENS for b in budgets):
        raise ValueError("Expected unique positive reasoning budgets below 2048")
    scope = bundle.get("overview", {}).get("comparison_scopes", {}).get("advanced", {})
    points = {}
    runs = bundle.get("runs", {})
    frontier = {p["model_signature"]: p for p in scope.get("frontier", {}).get("points", [])}
    for row in scope.get("decision", {}).get("model_summaries", []):
        run_id = row.get("source_run_id")
        point = frontier.get(row.get("model_signature"), {})
        latency = point.get("latency_p50_ms")
        if (
            row.get("run_group") == campaign and row.get("model_key") == model_key
            and row.get("sampling_policy") == "model-card"
            and row.get("quality_coverage_complete") is True
            and row.get("quality_coverage_capabilities") == 5
            and row.get("observed_case_count") == 300
            and runs.get(run_id, {}).get("run", {}).get("status") == "COMPLETED"
            and type(latency) in (float, int) and math.isfinite(latency) and latency > 0
            and point.get("reasoning_budget") == row.get("reasoning_budget")
        ):
            points.setdefault(row.get("reasoning_budget"), set()).add(run_id)
    observed = [budget for budget in budgets if len(points.get(budget, ())) == 1]
    distinct_run_ids = {rid for budget in observed for rid in points[budget]}
    return {"campaign": campaign, "model_key": model_key, "expected_budgets": list(budgets),
            "observed_budgets": observed, "observed_cases": len(observed) * 300,
            "coverage_ok": observed == list(budgets) and len(distinct_run_ids) == len(budgets)}


def model_card_coverage(bundle: dict, model_keys: list[str]) -> dict:
    """Require a comparable, complete publisher run for each requested model alias."""
    scope = bundle.get("overview", {}).get("comparison_scopes", {}).get("advanced", {})
    frontier = {p["model_signature"]: p for p in scope.get("frontier", {}).get("points", [])}
    runs = bundle.get("runs", {})
    matches: dict[str, set[str]] = defaultdict(set)
    for row in scope.get("decision", {}).get("model_summaries", []):
        run_id = row.get("source_run_id")
        key = row.get("model_key")
        point = frontier.get(row.get("model_signature"), {})
        latency = point.get("latency_p50_ms")
        if (
            key in model_keys and row.get("source_model_signature")
            and row.get("sampling_policy") == "model-card"
            and row.get("quality_coverage_complete") is True
            and row.get("quality_coverage_capabilities") == 5
            and row.get("observed_case_count") == 300
            and runs.get(run_id, {}).get("run", {}).get("status") == "COMPLETED"
            and point.get("source_run_id") == run_id
            and type(latency) in (float, int) and math.isfinite(latency) and latency > 0
        ):
            matches[key].add(run_id)
    missing = sorted(set(model_keys) - matches.keys())
    return {"required_models": sorted(set(model_keys)),
            "matched_runs": {key: sorted(value) for key, value in sorted(matches.items())},
            "missing_models": missing, "coverage_ok": not missing}


def missing_historical_configurations(prior: dict, candidate: dict) -> list[str]:
    """Protect already-published derived comparison identities during reproject."""
    def identities(bundle: dict) -> set[str]:
        scope = bundle.get("overview", {}).get("comparison_scopes", {}).get("advanced", {})
        return {row["model_signature"] for row in scope.get("decision", {}).get("model_summaries", [])
                if row.get("source_model_signature") and row.get("sampling_policy") == "model-card"}

    return sorted(identities(prior) - identities(candidate))
