"""Read-only admission of reviewed reasoning-budget experiments to Advanced v1.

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
QWEN_SOURCE = "https://huggingface.co/Qwen/Qwen3.8-27B"
REQUIRED_BUDGETS = (64, 128, 256, 512)
SAMPLING_KEYS = {"temperature", "top_p", "top_k", "min_p", "repeat_penalty", "presence_penalty"}


def comparison_identity(model_signature: str, configuration_id: str) -> str:
    payload = json.dumps([model_signature, configuration_id], separators=(",", ":"))
    return "sha256:configuration:" + hashlib.sha256(payload.encode()).hexdigest()


def verified_card(row: dict) -> dict | None:
    """Check the recorded publisher profile and configuration ID, not a model default."""
    from model_capability_bench.model_card_sampling import card_configuration_id, validate_settings

    if row.get("model_key") != QWEN_MODEL or row.get("sweep_id") != "reasoning-budget":
        return None
    try:
        provenance = json.loads(row["sampling_json"])
        inference = json.loads(row["inference_json"])
        runtime = json.loads(row["runtime_json"])
        profile = provenance["model_card_profile"]
        settings = profile["settings"]
        budget = inference["reasoning_budget"]
        validate_settings(settings)
        if (
            provenance.get("sampling_policy") != "model-card"
            or profile.get("source") != QWEN_SOURCE
            or profile.get("id") != "qwen38-thinking"
            or not profile.get("retrieved_on")
            or set(settings) != SAMPLING_KEYS
            or type(budget) is not int or not 0 < budget < 2048
            or inference != {**settings, "max_output_tokens": 2048, "reasoning_budget": budget}
            or runtime != {}
            or row["configuration_id"] != card_configuration_id(
                inference, {**provenance, "runtime": runtime, "sweep_id": "reasoning-budget"}
            )
        ):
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
            "requested_thinking": f'budget-{identity["reasoning_budget"]}',
        })
    return aligned


def _signature_catalog(suite: Any, inference_configs: list[dict], canonical: dict) -> dict:
    from model_capability_bench.observability import benchmark_signature
    from model_capability_bench.runner.capability_data import load_capability_datasets
    from model_capability_bench.runner.contracts import RunnerConfig
    from model_capability_bench.runner.engine import _configured_generation

    result = {}
    if suite.suite.suite_id != "capability-advanced" or suite.suite.version != "1":
        return result
    with TemporaryDirectory(prefix="mcb-aligned-advanced-") as tmp:
        loaded = {}
        for cap in suite.resolved_capabilities:
            cid = cap.spec.capability_id
            task = suite.tasks.get(cap.spec.task_id)
            ds = load_capability_datasets(
                suite=suite, capability=cap, profile=suite.profiles["advanced"],
                profile_id="advanced", cache_dir=Path(tmp), seed=42, cache={},
            )
            args = {"suite_id": suite.suite.suite_id, "suite_version": suite.suite.version,
                    "capability": cap, "task": task, "loaded_datasets": ds,
                    "profile_id": "advanced", "seed": 42}
            # Refuse to align a changed dataset, prompt, task or scoring protocol.
            if benchmark_signature(**args, generation=suite.suite.generation) != canonical.get(cid):
                return {}
            sample_ids = {(did, sample.sample_id) for did, data in ds.items()
                          for sample in data.samples}
            loaded[cid] = (args, sample_ids, next(m.name for m in cap.spec.metrics if m.primary))
        if set(loaded) != set(canonical):
            return {}
        for config in inference_configs:
            key = json.dumps(config, sort_keys=True)
            if key in result:
                continue
            generation = _configured_generation(
                suite.suite.generation,
                RunnerConfig(run_group="alignment", profile="advanced",
                             model_keys=(QWEN_MODEL,), seed=42, inference_config=config),
            )
            result[key] = {
                cid: {"signature": benchmark_signature(**args, generation=generation),
                      "sample_ids": ids, "primary_metric": metric}
                for cid, (args, ids, metric) in loaded.items()
            }
    return result


def reviewed_advanced_rows(connection: Any, canonical: dict) -> list[dict]:
    from .decision_summary import _rows

    if not connection.execute(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_name = 'run_sampling_metadata'"
    ).fetchone()[0]:
        return []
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
          AND r.suite_id = 'capability-advanced' AND r.suite_version = '1'
          AND r.profile = 'advanced' AND r.seed = 42 AND b.profile = 'advanced'
          AND rc.experiment_kind = 'sensitivity' AND rc.sweep_id = 'reasoning-budget'
          AND b.model_key = ?
        ORDER BY r.completed_at_utc DESC, b.run_id DESC, b.capability_id
    """, [QWEN_MODEL])
    by_run = defaultdict(list)
    for row in rows:
        by_run[row["run_id"]].append(row)
    reviewed = [(group, identity) for group in by_run.values()
                if (identity := verified_card(group[0])) is not None]
    if not reviewed:
        return []
    from model_capability_bench.suite import load_capability_suite

    suite = load_capability_suite(Path(__file__).resolve().parents[3], suite_name="advanced")
    catalog = _signature_catalog(suite, [i["inference_config"] for _, i in reviewed], canonical)
    selected = {}
    for group, identity in reviewed:
        key = json.dumps(identity["inference_config"], sort_keys=True)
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


def campaign_coverage(bundle: dict, campaign: str) -> dict:
    """Publication guard: require four complete aligned points from this campaign."""
    scope = bundle.get("overview", {}).get("comparison_scopes", {}).get("advanced", {})
    points = {}
    runs = bundle.get("runs", {})
    frontier = {p["model_signature"]: p for p in scope.get("frontier", {}).get("points", [])}
    for row in scope.get("decision", {}).get("model_summaries", []):
        run_id = row.get("source_run_id")
        point = frontier.get(row.get("model_signature"), {})
        latency = point.get("latency_p50_ms")
        if (
            row.get("run_group") == campaign and row.get("model_key") == QWEN_MODEL
            and row.get("sampling_policy") == "model-card"
            and row.get("quality_coverage_complete") is True
            and row.get("quality_coverage_capabilities") == 5
            and row.get("observed_case_count") == 300
            and runs.get(run_id, {}).get("run", {}).get("status") == "COMPLETED"
            and type(latency) in (float, int) and math.isfinite(latency) and latency > 0
            and point.get("reasoning_budget") == row.get("reasoning_budget")
        ):
            points.setdefault(row.get("reasoning_budget"), set()).add(run_id)
    observed = [budget for budget in REQUIRED_BUDGETS if len(points.get(budget, ())) == 1]
    distinct_run_ids = {rid for budget in observed for rid in points[budget]}
    return {"campaign": campaign, "expected_budgets": list(REQUIRED_BUDGETS),
            "observed_budgets": observed, "observed_cases": len(observed) * 300,
            "coverage_ok": observed == list(REQUIRED_BUDGETS) and len(distinct_run_ids) == 4}
