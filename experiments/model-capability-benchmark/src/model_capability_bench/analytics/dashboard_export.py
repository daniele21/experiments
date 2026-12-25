from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from model_capability_bench.analytics.advanced_configurations import reviewed_advanced_rows
from model_capability_bench.analytics.comparison_scope import (
    ADVANCED_COUNTS,
    ADVANCED_SIGNATURES,
    ADVANCED_V2_SIGNATURES,
    build_comparison_scope,
)
from model_capability_bench.analytics.decision_summary import (
    _load_models_yaml_config,
    build_decision_overview,
)
from model_capability_bench.analytics.pareto import build_frontier_payload
from model_capability_bench.analytics.public_bundle import write_public_bundle
from model_capability_bench.analytics.sensitivity import build_sensitivity_payload
from model_capability_bench.runner.comparison import paired_binary_comparison


def _duckdb():
    try:
        import duckdb
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError("DuckDB is required for dashboard export.") from exc
    return duckdb


def _decode_json(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except json.JSONDecodeError:
        return value


def _rows(connection: Any, query: str, params: list[Any] | None = None) -> list[dict[str, Any]]:
    cursor = connection.execute(query, params or [])
    columns = [item[0] for item in cursor.description]
    return [dict(zip(columns, row, strict=True)) for row in cursor.fetchall()]


def export_dashboard_data(
    *,
    database_path: Path,
    output_dir: Path,
    result_view: str = "latest",
    public_output_path: Path | None = None,
) -> dict[str, str]:
    if result_view not in {"latest", "standard"}:
        raise ValueError("result_view must be latest or standard")
    quality_view = "v_latest_quality_results" if result_view == "latest" else "v_current_quality_results"
    database_path = database_path.resolve()
    output_dir = output_dir.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    duckdb = _duckdb()
    connection = duckdb.connect(str(database_path), read_only=True)
    try:
        current = _rows(
            connection,
            f"""
            SELECT
                q.run_id,
                q.model_key,
                q.model_signature,
                q.benchmark_signature,
                q.execution_signature,
                q.capability_id,
                q.task_id,
                q.profile,
                q.sample_count,
                q.status,
                q.failure_count,
                q.primary_metric,
                q.primary_value,
                q.comparison_metric,
                q.practical_delta,
                q.completed_at_utc,
                r.git_commit,
                m.model_id,
                m.effective_model_id,
                m.runtime_key,
                m.provider_key,
                m.deployment,
                m.quantization,
                m.artifact_format,
                m.family,
                m.parameters_b,
                m.artifact_size_bytes,
                rc.experiment_kind,
                rc.inference_json AS generation_policy
            FROM {quality_view} q
            JOIN models m
              ON m.run_id = q.run_id
             AND m.model_key = q.model_key
            JOIN runs r
              ON r.run_id = q.run_id
            LEFT JOIN run_configurations rc ON rc.run_id = q.run_id
            ORDER BY q.capability_id, q.model_key
            """,
        )
        runs = _rows(
            connection,
            """
            SELECT *
            FROM runs
            ORDER BY completed_at_utc DESC, run_id DESC
            """,
        )
        current_resources = _rows(
            connection,
            """
            SELECT *
            FROM v_current_resource_results
            ORDER BY capability_id, model_key
            """,
        )
        resources_by_cell = {
            (
                str(row["run_id"]),
                str(row["model_key"]),
                str(row["capability_id"]),
            ): row
            for row in current_resources
        }
        for row in current:
            row["generation_policy"] = _decode_json(row.get("generation_policy"))
            row["resource_summary"] = resources_by_cell.get(
                (
                    str(row["run_id"]),
                    str(row["model_key"]),
                    str(row["capability_id"]),
                )
            )

        models_config = _load_models_yaml_config()
        capabilities = sorted({row["capability_id"] for row in current})
        # Register only original identities in the evidence archive, including a
        # model that has measured sensitivity evidence but no standard result.
        reviewed = reviewed_advanced_rows(connection, ADVANCED_SIGNATURES)
        reviewed_v2 = reviewed_advanced_rows(connection, ADVANCED_V2_SIGNATURES, suite_name="advanced-v2")
        models = {}
        for row in current + reviewed + reviewed_v2:
            sig = row.get("source_model_signature") or row["model_signature"]
            if sig not in models:
                m_key = str(row["model_key"])
                cfg = (
                    models_config.get(m_key)
                    or models_config.get(str(row.get("effective_model_id") or ""))
                    or models_config.get(str(row.get("model_id") or ""))
                    or {}
                )
                artifact = cfg.get("artifact") or {}
                models[sig] = {
                    "model_key": m_key,
                    "model_id": row["model_id"],
                    "effective_model_id": row["effective_model_id"],
                    "model_signature": sig,
                    "runtime_key": row["runtime_key"],
                    "provider_key": row["provider_key"],
                    "deployment": row["deployment"],
                    "family": row.get("family") or cfg.get("family"),
                    "parameters_b": row.get("parameters_b") if row.get("parameters_b") is not None else cfg.get("parameters_b"),
                    "quantization": row.get("quantization") or artifact.get("quantization"),
                    "artifact_format": row.get("artifact_format") or artifact.get("format"),
                    "artifact_size_bytes": (
                        row.get("artifact_size_bytes")
                        if row.get("artifact_size_bytes") is not None
                        else artifact.get("size_bytes")
                    ),
                    "tags": cfg.get("tags") or [],
                    "requested_thinking": (cfg.get("metadata") or {}).get("comparison_thinking"),
                }

        core_cells = [r for r in current if not r["capability_id"].startswith("advanced-")]
        advanced_cells = [r for r in current if r["capability_id"] in ADVANCED_COUNTS]
        decision = build_decision_overview(connection, core_cells)
        advanced_decision = build_decision_overview(connection, advanced_cells)
        # Do not duplicate the same evidence under both its original and derived
        # analysis identity. Keep the original cells and archive unchanged.
        reviewed_sources = {(r["source_run_id"], r["source_model_signature"]) for r in reviewed + reviewed_v2}
        comparison_current = [r for r in current if (r["run_id"], r["model_signature"]) not in reviewed_sources]
        comparison_scopes = {
            "core": build_comparison_scope(connection, current, "core"),
            "advanced": build_comparison_scope(connection, comparison_current + reviewed, "advanced"),
            "advanced-v2": build_comparison_scope(connection, comparison_current + reviewed_v2, "advanced-v2"),
            "advanced-v2-extended": build_comparison_scope(connection, comparison_current, "advanced-v2-extended"),
        }
        for summary in (decision["model_summaries"] + advanced_decision["model_summaries"]
                        + [r for scope in comparison_scopes.values()
                           for r in scope["decision"]["model_summaries"]]):
            metadata = models.get(summary.get("source_model_signature") or summary["model_signature"], {})
            for key in (
                "family",
                "parameters_b",
                "quantization",
                "artifact_format",
                "artifact_size_bytes",
                "requested_thinking",
            ):
                if summary.get("source_model_signature"):
                    if key != "requested_thinking" and summary.get(key) is None:
                        summary[key] = metadata.get(key)
                else:
                    summary[key] = metadata.get(key)
        frontier = build_frontier_payload(decision["model_summaries"])
        for scope in comparison_scopes.values():
            scope["frontier"] = build_frontier_payload(scope["decision"]["model_summaries"])
        sensitivity = build_sensitivity_payload(connection)
        overview = {
            "schema_version": "2",
            "result_view": result_view,
            "consolidations": [
                {"run_id": row["run_id"], "model_key": row["model_key"],
                 "capability_id": row["capability_id"], "generation_policy": row["generation_policy"]}
                for row in current if row.get("experiment_kind") == "consolidated"
            ],
            "models": list(models.values()),
            "capabilities": capabilities,
            "cells": current,
            "runs": runs[:12],
            "decision": decision,
            "frontier": frontier,
            "comparison_scopes": comparison_scopes,
            "sensitivity": sensitivity,
        }
        overview_path = output_dir / "overview.json"
        overview_path.write_text(
            json.dumps(overview, indent=2, sort_keys=True),
            encoding="utf-8",
        )

        capability_dir = output_dir / "capabilities"
        capability_dir.mkdir(parents=True, exist_ok=True)
        for capability_id in capabilities:
            cells = [row for row in current if row["capability_id"] == capability_id]
            benchmark_signatures = sorted(
                {row["benchmark_signature"] for row in cells}
            )
            capability_decision = (comparison_scopes["advanced-v2"]["decision"] if capability_id.startswith("advanced-v2-")
                                   else advanced_decision if capability_id in ADVANCED_COUNTS else decision)
            payload = {
                "schema_version": "2",
                "capability_id": capability_id,
                "cells": cells,
                "benchmark_signatures": benchmark_signatures,
                "cases": [],
                "family_breakdown": [],
                "disagreements": [],
                "decision": {
                    "capability_summaries": [
                        row
                        for row in capability_decision["capability_summaries"]
                        if row["capability_id"] == capability_id
                    ],
                    "dataset_summaries": [
                        row
                        for row in capability_decision["dataset_summaries"]
                        if row["capability_id"] == capability_id
                    ],
                },
            }
            if len(benchmark_signatures) == 1:
                sig = benchmark_signatures[0]
                case_rows = _rows(
                    connection,
                    f"""
                    SELECT
                        c.run_id,
                        c.case_id,
                        c.attempt,
                        c.model_key,
                        c.model_signature,
                        c.sample_id,
                        c.dataset_id,
                        c.family,
                        c.difficulty,
                        c.challenge_type,
                        c.inference_valid,
                        c.evaluation_valid,
                        c.expected_json,
                        c.prediction_json,
                        c.latency_ms,
                        c.input_tokens,
                        c.output_tokens,
                        c.estimated_cost_usd,
                        cm.metric,
                        cm.value
                    FROM cases c
                    LEFT JOIN case_metrics cm
                      ON cm.run_id = c.run_id
                     AND cm.case_id = c.case_id
                     AND cm.attempt = c.attempt
                    WHERE c.capability_id = ?
                      AND c.benchmark_signature = ?
                      AND c.run_id IN (
                          SELECT run_id
                          FROM {quality_view}
                          WHERE capability_id = ?
                            AND benchmark_signature = ?
                      )
                    ORDER BY c.sample_id, c.model_key, cm.metric
                    """,
                    [capability_id, sig, capability_id, sig],
                )
                payload["cases"] = case_rows

                primary_by_model = {
                    row["model_key"]: row["primary_metric"]
                    for row in cells
                }
                primary_rows = [
                    row
                    for row in case_rows
                    if row["metric"] == primary_by_model.get(row["model_key"])
                    and row["value"] is not None
                ]
                grouped: dict[tuple[str, str], list[float]] = {}
                for row in primary_rows:
                    family = row["family"] or "unclassified"
                    grouped.setdefault(
                        (row["model_key"], family),
                        [],
                    ).append(float(row["value"]))
                payload["family_breakdown"] = [
                    {
                        "model_key": model_key,
                        "family": family,
                        "value": sum(values) / len(values),
                        "sample_count": len(values),
                    }
                    for (model_key, family), values in sorted(grouped.items())
                ]

                comparable_models = sorted(
                    {row["model_key"] for row in primary_rows}
                )
                disagreements: list[dict[str, Any]] = []
                if len(comparable_models) == 2:
                    model_a, model_b = comparable_models
                    by_sample: dict[str, dict[str, dict[str, Any]]] = {}
                    for row in primary_rows:
                        by_sample.setdefault(row["sample_id"], {})[
                            row["model_key"]
                        ] = row
                    for sample_id, pair in sorted(by_sample.items()):
                        if model_a not in pair or model_b not in pair:
                            continue
                        a = pair[model_a]
                        b = pair[model_b]
                        if not (
                            a["inference_valid"]
                            and a["evaluation_valid"]
                            and b["inference_valid"]
                            and b["evaluation_valid"]
                        ):
                            outcome = "pipeline_failure"
                        else:
                            a_ok = float(a["value"]) == 1.0
                            b_ok = float(b["value"]) == 1.0
                            if a_ok and b_ok:
                                outcome = "both_correct"
                            elif a_ok:
                                outcome = "a_only_correct"
                            elif b_ok:
                                outcome = "b_only_correct"
                            else:
                                outcome = "both_wrong"
                        disagreements.append(
                            {
                                "sample_id": sample_id,
                                "model_a": model_a,
                                "model_b": model_b,
                                "outcome": outcome,
                                "family": a["family"],
                                "difficulty": a["difficulty"],
                                "challenge_type": a["challenge_type"],
                                "dataset_id": a["dataset_id"],
                                "case_a": a["case_id"],
                                "case_b": b["case_id"],
                                "value_a": a["value"],
                                "value_b": b["value"],
                                "expected": _decode_json(a["expected_json"]),
                                "prediction_a": _decode_json(a["prediction_json"]),
                                "prediction_b": _decode_json(b["prediction_json"]),
                            }
                        )
                payload["disagreements"] = disagreements
                if len(comparable_models) == 2:
                    model_a, model_b = comparable_models

                    def comparison_evidence(
                        model_key: str,
                        primary_by_model: dict[str, str] = primary_by_model,
                        primary_rows: list[dict[str, Any]] = primary_rows,
                    ) -> list[dict[str, Any]]:
                        return [
                            {
                                "state": {
                                    "metadata": {
                                        "sample_id": row["sample_id"],
                                    }
                                },
                                "evaluation": {
                                    "record": {
                                        "metrics": [
                                            {
                                                "name": primary_by_model[model_key],
                                                "value": row["value"],
                                            }
                                        ]
                                    }
                                },
                            }
                            for row in primary_rows
                            if row["model_key"] == model_key
                        ]

                    payload["comparison"] = paired_binary_comparison(
                        comparison_evidence(model_a),
                        comparison_evidence(model_b),
                        metric_name=primary_by_model[model_a],
                        practical_delta=(
                            float(cells[0]["practical_delta"])
                            if cells
                            and cells[0].get("practical_delta") is not None
                            else None
                        ),
                    ) | {
                        "model_a": model_a,
                        "model_b": model_b,
                    }
            (capability_dir / f"{capability_id}.json").write_text(
                json.dumps(payload, indent=2, sort_keys=True),
                encoding="utf-8",
            )

        model_dir = output_dir / "models"
        model_dir.mkdir(parents=True, exist_ok=True)
        model_index: dict[str, str] = {}
        current_model_signatures = sorted(models)
        for model_signature in current_model_signatures:
            model_rows = _rows(
                connection,
                """
                SELECT
                    m.*,
                    r.completed_at_utc,
                    r.status AS run_status,
                    r.git_commit
                FROM models m
                JOIN runs r ON r.run_id = m.run_id
                WHERE m.model_signature = ?
                ORDER BY r.completed_at_utc DESC, m.run_id DESC
                """,
                [model_signature],
            )
            history = _rows(
                connection,
                """
                SELECT *
                FROM v_model_history
                WHERE model_signature = ?
                ORDER BY capability_id, completed_at_utc, run_id
                """,
                [model_signature],
            )
            current_cells = [
                row
                for row in current
                if row["model_signature"] == model_signature
            ]
            file_id = model_signature.split(":")[-1][:20]
            filename = f"{file_id}.json"
            model_index[model_signature] = f"models/{filename}"
            (model_dir / filename).write_text(
                json.dumps(
                    {
                        "schema_version": "2",
                        "model_signature": model_signature,
                        "model": model_rows[0] if model_rows else None,
                        "current_cells": current_cells,
                        "history": history,
                        "decision_summary": next(
                            (
                                row
                                for row in (decision["model_summaries"] + advanced_decision["model_summaries"])
                                if row["model_signature"] == model_signature
                            ),
                            None,
                        ),
                    },
                    indent=2,
                    sort_keys=True,
                ),
                encoding="utf-8",
            )

        run_dir = output_dir / "runs"
        run_dir.mkdir(parents=True, exist_ok=True)
        run_index: dict[str, str] = {}
        lifecycle_prefixes = (
            "run.",
            "model.",
            "capability.",
            "projection.",
            "share.",
        )
        for run in runs:
            run_id = str(run["run_id"])
            run_index[run_id] = f"runs/{run_id}.json"
            run_models = _rows(
                connection,
                """
                SELECT *
                FROM models
                WHERE run_id = ?
                ORDER BY model_key
                """,
                [run_id],
            )
            run_cells = _rows(
                connection,
                """
                SELECT *
                FROM benchmark_cells
                WHERE run_id = ?
                ORDER BY model_key, capability_id
                """,
                [run_id],
            )
            lifecycle_events = _rows(
                connection,
                """
                SELECT *
                FROM events
                WHERE run_id = ?
                ORDER BY timestamp_utc, event_type
                """,
                [run_id],
            )
            lifecycle_events = [
                event
                for event in lifecycle_events
                if str(event["event_type"]).startswith(lifecycle_prefixes)
            ]
            run_configuration_rows = _rows(
                connection,
                """
                SELECT *
                FROM run_configurations
                WHERE run_id = ?
                """,
                [run_id],
            )
            run_resources = _rows(
                connection,
                """
                SELECT
                    model_key,
                    capability_id,
                    MAX(execution_signature) AS execution_signature,
                    MAX(source) AS source,
                    MAX(scope) AS scope,
                    SUM(sample_count) AS sample_count,
                    AVG(sample_interval_ms) AS sample_interval_ms,
                    AVG(process_cpu_percent_avg) AS process_cpu_percent_avg,
                    AVG(process_rss_bytes_avg) AS process_rss_bytes_avg,
                    MAX(process_rss_bytes_peak) AS process_rss_bytes_peak,
                    MIN(system_available_memory_bytes_min)
                        AS system_available_memory_bytes_min,
                    MAX(accelerator_memory_bytes_peak)
                        AS accelerator_memory_bytes_peak,
                    SUM(sampling_error_count) AS sampling_error_count
                FROM resource_summaries
                WHERE run_id = ?
                GROUP BY model_key, capability_id
                ORDER BY model_key, capability_id
                """,
                [run_id],
            )
            failures = _rows(
                connection,
                """
                SELECT
                    event_type,
                    COALESCE(error_type, 'unknown') AS error_type,
                    COUNT(*) AS count,
                    MIN(timestamp_utc) AS first_at,
                    MAX(timestamp_utc) AS last_at
                FROM events
                WHERE run_id = ?
                  AND error_type IS NOT NULL
                GROUP BY event_type, error_type
                ORDER BY count DESC, event_type
                """,
                [run_id],
            )
            (run_dir / f"{run_id}.json").write_text(
                json.dumps(
                    {
                        "schema_version": "1",
                        "run": run,
                        "models": run_models,
                        "configuration": (
                            run_configuration_rows[0]
                            if run_configuration_rows
                            else None
                        ),
                        "cells": run_cells,
                        "timeline": lifecycle_events,
                        "resources": run_resources,
                        "failure_summary": failures,
                    },
                    indent=2,
                    sort_keys=True,
                ),
                encoding="utf-8",
            )

        index_path = output_dir / "index.json"
        index_path.write_text(
            json.dumps(
                {
                    "schema_version": "2",
                    "overview": "overview.json",
                    "capabilities": {
                        capability_id: f"capabilities/{capability_id}.json"
                        for capability_id in capabilities
                    },
                    "models": model_index,
                    "runs": run_index,
                },
                indent=2,
                sort_keys=True,
            ),
            encoding="utf-8",
        )
    finally:
        connection.close()

    if public_output_path is None:
        public_output_path = (
            output_dir.parent.parent / "published" / "dashboard-data.json"
            if output_dir.name == "dashboard" and output_dir.parent.name == "analytics"
            else output_dir / "dashboard-data.json"
        )
    bundle_path = write_public_bundle(output_dir, destination=public_output_path)
    return {
        "index": str(output_dir / "index.json"),
        "overview": str(output_dir / "overview.json"),
        "bundle": str(bundle_path),
    }
