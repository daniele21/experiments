from __future__ import annotations

import contextlib
import json
import sys
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from benchmark_core import read_jsonl_records, sha256_file

from model_capability_bench.observability.signatures import stable_signature

# Suppress DuckDB's repeated sys.path scans for uninstalled pandas on every execute() call
if "pandas" not in sys.modules:
    sys.modules["pandas"] = None

CANONICAL_MATH_V2_BENCHMARK_SIG = (
    "sha256:benchmark:2c517d2bdadd3d3525dbe397c2b0f47388992caec0ce151a3a514c119fae23b1"
)


@dataclass(frozen=True)
class ProjectionSummary:
    database_path: str
    discovered_runs: int
    projected_runs: int
    skipped_runs: int
    quarantined_runs: int


def _duckdb():
    try:
        import duckdb
    except ImportError as exc:  # pragma: no cover - dependency/configuration boundary
        raise RuntimeError(
            "DuckDB is required for analytics projection. Run uv sync first."
        ) from exc
    return duckdb


def _run_dirs(results_root: Path) -> list[Path]:
    runs_root = results_root / "runs"
    if not runs_root.is_dir():
        return []
    return sorted(
        {
            path.parent
            for path in runs_root.rglob("run_manifest.json")
            if path.is_file()
        }
    )


def _mapping(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _text(value: Any) -> str:
    return str(value or "")


def _legacy_model_signature(model: Mapping[str, Any]) -> str:
    return stable_signature(
        "model",
        {
            "legacy": True,
            "model_key": model.get("model_key"),
            "model_id": model.get("model_id"),
            "effective_model_id": model.get("effective_model_id"),
            "runtime_key": model.get("runtime_key"),
        },
    )


def _legacy_execution_signature(model: Mapping[str, Any]) -> str:
    return stable_signature(
        "execution",
        {
            "legacy": True,
            "runtime_key": model.get("runtime_key"),
            "provider_key": model.get("provider_key"),
            "deployment": model.get("deployment"),
        },
    )


def _legacy_benchmark_signature(
    manifest: Mapping[str, Any],
    capability: Mapping[str, Any],
) -> str:
    suite = _mapping(manifest.get("suite"))
    return stable_signature(
        "benchmark",
        {
            "legacy": True,
            "suite_id": suite.get("suite_id"),
            "suite_version": suite.get("version"),
            "profile": suite.get("profile"),
            "seed": suite.get("seed"),
            "capability": capability,
        },
    )


def _signature_catalog(manifest: Mapping[str, Any]) -> Mapping[str, Any]:
    direct = manifest.get("signatures")
    if isinstance(direct, Mapping):
        return direct
    run = _mapping(manifest.get("run"))
    metadata = _mapping(run.get("metadata"))
    signatures = metadata.get("signatures")
    return signatures if isinstance(signatures, Mapping) else {}


def _run_event_times(
    run_dir: Path,
    run_id: str,
) -> tuple[str | None, str | None]:
    started: str | None = None
    completed: str | None = None
    for event in read_jsonl_records(run_dir / "events.jsonl"):
        metadata = _mapping(event.get("metadata"))
        event_run_id = _text(event.get("run_id") or metadata.get("run_id"))
        if event_run_id != run_id:
            continue
        event_type = _text(event.get("event_type") or event.get("event"))
        timestamp = _text(event.get("timestamp_utc")) or None
        if event_type in {"run.started", "run_started"} and timestamp is not None:
            started = min(started, timestamp) if started is not None else timestamp
        if event_type in {"run.completed", "run_completed"} and timestamp is not None:
            completed = max(completed, timestamp) if completed is not None else timestamp
    return started, completed


def _status(manifest: Mapping[str, Any]) -> str:
    run = _mapping(manifest.get("run"))
    planned = int(run.get("planned_cases") or 0)
    completed = int(run.get("completed_cases") or 0)
    failed = int(run.get("failed_cases") or 0)
    model_failures = int(run.get("model_failures") or 0)
    if model_failures > 0:
        return "PARTIAL" if completed > 0 else "FAILED"
    if failed > 0:
        return "PARTIAL"
    if planned > 0 and completed + int(run.get("skipped_cases") or 0) >= planned:
        return "COMPLETED"
    return "PARTIAL"


def _primary_metrics(capabilities: Iterable[Mapping[str, Any]]) -> dict[str, str]:
    result: dict[str, str] = {}
    for capability in capabilities:
        capability_id = _text(capability.get("capability_id"))
        for metric in capability.get("metrics") or []:
            if isinstance(metric, Mapping) and metric.get("primary") is True:
                result[capability_id] = _text(metric.get("name"))
                break
    return result


def _read_aggregates(run_dir: Path, run_id: str) -> list[Mapping[str, Any]]:
    return [
        item
        for item in read_jsonl_records(run_dir / "aggregates.jsonl")
        if _text(item.get("run_id")) == run_id
    ]


def _read_report_indices(run_dir: Path, run_id: str) -> list[Mapping[str, Any]]:
    return [
        item
        for item in read_jsonl_records(run_dir / "report_index.jsonl")
        if _text(item.get("run_id")) == run_id
    ]


def _read_resource_summaries(
    run_dir: Path,
    run_id: str,
) -> list[Mapping[str, Any]]:
    return [
        item
        for item in read_jsonl_records(run_dir / "resource_summary.jsonl")
        if _text(_mapping(item.get("metadata")).get("run_id")) == run_id
    ]


def _read_case_records(
    run_dir: Path,
    run_id: str,
) -> list[tuple[Mapping[str, Any], Mapping[str, Any]]]:
    raw = {}
    for item in read_jsonl_records(run_dir / "raw.jsonl"):
        record = _mapping(item.get("record"))
        if _text(record.get("run_id")) != run_id:
            continue
        key = (_text(item.get("case_id")), int(item.get("attempt") or 0))
        raw[key] = item

    evaluations = {}
    for item in read_jsonl_records(run_dir / "evaluation.jsonl"):
        record = _mapping(item.get("record"))
        if _text(record.get("run_id")) != run_id:
            continue
        key = (_text(item.get("case_id")), int(item.get("attempt") or 0))
        evaluations[key] = item

    return [
        (raw[key], evaluations[key])
        for key in sorted(set(raw).intersection(evaluations))
    ]


def _create_schema(connection: Any) -> None:
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS runs (
            run_id VARCHAR PRIMARY KEY,
            run_group VARCHAR,
            source_dir VARCHAR,
            created_at_utc VARCHAR,
            completed_at_utc VARCHAR,
            status VARCHAR,
            suite_id VARCHAR,
            suite_version VARCHAR,
            profile VARCHAR,
            seed BIGINT,
            git_commit VARCHAR,
            manifest_checksum VARCHAR,
            integrity_state VARCHAR
        );

        CREATE TABLE IF NOT EXISTS models (
            run_id VARCHAR,
            model_key VARCHAR,
            model_id VARCHAR,
            effective_model_id VARCHAR,
            model_signature VARCHAR,
            execution_signature VARCHAR,
            runtime_key VARCHAR,
            provider_key VARCHAR,
            deployment VARCHAR,
            quantization VARCHAR,
            artifact_format VARCHAR,
            family VARCHAR,
            parameters_b DOUBLE,
            artifact_size_bytes BIGINT,
            PRIMARY KEY (run_id, model_key)
        );

        CREATE TABLE IF NOT EXISTS run_configurations (
            run_id VARCHAR PRIMARY KEY,
            configuration_id VARCHAR,
            experiment_kind VARCHAR,
            sweep_id VARCHAR,
            label VARCHAR,
            changed_dimension VARCHAR,
            is_baseline BOOLEAN,
            inference_json VARCHAR,
            runtime_json VARCHAR
        );

        CREATE TABLE IF NOT EXISTS execution_environments (
            run_id VARCHAR,
            execution_signature VARCHAR,
            system VARCHAR,
            release VARCHAR,
            machine VARCHAR,
            cpu_model VARCHAR,
            total_memory_bytes BIGINT,
            PRIMARY KEY (run_id, execution_signature)
        );

        CREATE TABLE IF NOT EXISTS run_pricing (
            run_id VARCHAR PRIMARY KEY,
            currency VARCHAR,
            as_of VARCHAR,
            processing VARCHAR,
            prices_json VARCHAR
        );

        CREATE TABLE IF NOT EXISTS benchmark_cells (
            run_id VARCHAR,
            model_key VARCHAR,
            model_signature VARCHAR,
            benchmark_signature VARCHAR,
            execution_signature VARCHAR,
            capability_id VARCHAR,
            task_id VARCHAR,
            profile VARCHAR,
            sample_count BIGINT,
            failure_count BIGINT,
            status VARCHAR,
            primary_metric VARCHAR,
            primary_value DOUBLE,
            comparison_metric VARCHAR,
            practical_delta DOUBLE,
            completed_at_utc VARCHAR,
            PRIMARY KEY (run_id, model_key, capability_id)
        );

        CREATE TABLE IF NOT EXISTS aggregates (
            run_id VARCHAR,
            model_key VARCHAR,
            capability_id VARCHAR,
            metric VARCHAR,
            value DOUBLE,
            sample_count BIGINT,
            failure_count BIGINT,
            "primary" BOOLEAN
        );

        CREATE TABLE IF NOT EXISTS cases (
            run_id VARCHAR,
            case_id VARCHAR,
            attempt BIGINT,
            model_key VARCHAR,
            model_signature VARCHAR,
            benchmark_signature VARCHAR,
            execution_signature VARCHAR,
            capability_id VARCHAR,
            dataset_id VARCHAR,
            sample_id VARCHAR,
            family VARCHAR,
            difficulty VARCHAR,
            challenge_type VARCHAR,
            inference_valid BOOLEAN,
            evaluation_valid BOOLEAN,
            expected_json VARCHAR,
            prediction_json VARCHAR,
            latency_ms DOUBLE,
            input_tokens BIGINT,
            cached_input_tokens BIGINT,
            output_tokens BIGINT,
            estimated_cost_usd DOUBLE,
            error_kind VARCHAR,
            raw_file VARCHAR,
            evaluation_file VARCHAR,
            PRIMARY KEY (run_id, case_id, attempt)
        );

        CREATE TABLE IF NOT EXISTS case_metrics (
            run_id VARCHAR,
            case_id VARCHAR,
            attempt BIGINT,
            metric VARCHAR,
            value DOUBLE,
            "primary" BOOLEAN
        );

        CREATE TABLE IF NOT EXISTS resource_summaries (
            run_id VARCHAR,
            case_id VARCHAR,
            attempt BIGINT,
            model_key VARCHAR,
            model_signature VARCHAR,
            execution_signature VARCHAR,
            capability_id VARCHAR,
            runtime_key VARCHAR,
            source VARCHAR,
            scope VARCHAR,
            sample_count BIGINT,
            sample_interval_ms DOUBLE,
            process_cpu_percent_avg DOUBLE,
            process_rss_bytes_avg DOUBLE,
            process_rss_bytes_peak DOUBLE,
            system_available_memory_bytes_min DOUBLE,
            accelerator_memory_bytes_peak DOUBLE,
            sampling_error_count BIGINT
        );

        CREATE TABLE IF NOT EXISTS native_llama_timings (
            run_id VARCHAR,
            case_id VARCHAR,
            attempt BIGINT,
            model_key VARCHAR,
            capability_id VARCHAR,
            source VARCHAR,
            prefill_ms DOUBLE,
            decode_ms DOUBLE,
            prefill_tokens_per_second DOUBLE,
            decode_tokens_per_second DOUBLE,
            cached_prompt_tokens BIGINT,
            processed_prompt_tokens BIGINT,
            generated_tokens BIGINT,
            PRIMARY KEY (run_id, case_id, attempt)
        );

        CREATE TABLE IF NOT EXISTS events (
            run_id VARCHAR,
            event_id VARCHAR,
            event_type VARCHAR,
            timestamp_utc VARCHAR,
            model_key VARCHAR,
            capability_id VARCHAR,
            dataset_id VARCHAR,
            sample_id VARCHAR,
            case_id VARCHAR,
            attempt BIGINT,
            status VARCHAR,
            duration_ms DOUBLE,
            error_type VARCHAR,
            error_message VARCHAR,
            metadata_json VARCHAR
        );

        CREATE OR REPLACE VIEW v_current_quality_results AS
        SELECT * EXCLUDE (rn)
        FROM (
            SELECT b.*,
                ROW_NUMBER() OVER (
                    PARTITION BY b.model_signature, b.benchmark_signature, b.capability_id
                    ORDER BY b.completed_at_utc DESC, b.run_id DESC
                ) AS rn
            FROM benchmark_cells b
            LEFT JOIN run_configurations rc ON rc.run_id = b.run_id
            WHERE b.status = 'COMPLETED'
              AND COALESCE(NULLIF(rc.experiment_kind, ''), 'standard') = 'standard'
        )
        WHERE rn = 1;

        CREATE OR REPLACE VIEW v_current_performance_results AS
        SELECT * EXCLUDE (rn)
        FROM (
            SELECT b.*,
                ROW_NUMBER() OVER (
                    PARTITION BY b.model_signature, b.benchmark_signature,
                                 b.execution_signature, b.capability_id
                    ORDER BY b.completed_at_utc DESC, b.run_id DESC
                ) AS rn
            FROM benchmark_cells b
            LEFT JOIN run_configurations rc ON rc.run_id = b.run_id
            WHERE b.status = 'COMPLETED'
              AND COALESCE(NULLIF(rc.experiment_kind, ''), 'standard') = 'standard'
        )
        WHERE rn = 1;

        CREATE OR REPLACE VIEW v_latest_quality_results AS
        WITH consolidated AS (
            SELECT b.*,
                ROW_NUMBER() OVER (
                    PARTITION BY b.model_signature, b.capability_id, b.profile
                    ORDER BY b.completed_at_utc DESC, b.run_id DESC
                ) AS rn
            FROM benchmark_cells b
            JOIN run_configurations rc ON rc.run_id = b.run_id
            WHERE b.status = 'COMPLETED' AND rc.experiment_kind = 'consolidated'
        )
        SELECT * EXCLUDE (rn) FROM consolidated WHERE rn = 1
        UNION ALL
        SELECT q.* FROM v_current_quality_results q
        WHERE NOT EXISTS (
            SELECT 1 FROM consolidated c
            WHERE c.rn = 1 AND c.model_signature = q.model_signature
              AND c.capability_id = q.capability_id AND c.profile = q.profile
        );

        CREATE OR REPLACE VIEW v_model_history AS
        SELECT
            b.*,
            CASE
                WHEN q.run_id = b.run_id THEN 'CURRENT'
                WHEN b.status = 'COMPLETED' THEN 'HISTORICAL'
                ELSE 'PARTIAL'
            END AS result_state
        FROM benchmark_cells b
        LEFT JOIN v_current_quality_results q
          ON q.run_id = b.run_id
         AND q.model_signature = b.model_signature
         AND q.benchmark_signature = b.benchmark_signature
         AND q.capability_id = b.capability_id;


        """
    )
    # Existing analytics databases remain valid; old evidence stays NULL.
    connection.execute("ALTER TABLE resource_summaries ADD COLUMN IF NOT EXISTS system_swap_used_bytes_peak DOUBLE")
    connection.execute("ALTER TABLE resource_summaries ADD COLUMN IF NOT EXISTS system_swap_delta_bytes DOUBLE")
    connection.execute("ALTER TABLE resource_summaries ADD COLUMN IF NOT EXISTS host_memory_pressure_max VARCHAR")
    connection.execute("ALTER TABLE resource_summaries ADD COLUMN IF NOT EXISTS process_physical_footprint_bytes_peak DOUBLE")
    connection.execute("ALTER TABLE resource_summaries ADD COLUMN IF NOT EXISTS process_disk_read_bytes_delta DOUBLE")
    connection.execute("ALTER TABLE resource_summaries ADD COLUMN IF NOT EXISTS process_disk_read_bytes_per_second DOUBLE")
    connection.execute("ALTER TABLE resource_summaries ADD COLUMN IF NOT EXISTS process_pageins_delta DOUBLE")
    connection.execute(
        """
        CREATE OR REPLACE VIEW v_current_resource_results AS
        SELECT
            r.run_id,
            r.model_key,
            r.capability_id,
            p.execution_signature,
            CASE WHEN COUNT(DISTINCT r.source) = 1
                 THEN MAX(r.source) ELSE 'mixed' END AS source,
            CASE WHEN COUNT(DISTINCT r.scope) = 1
                 THEN MAX(r.scope) ELSE 'mixed' END AS scope,
            SUM(r.sample_count) AS sample_count,
            AVG(r.sample_interval_ms) AS sample_interval_ms,
            AVG(r.process_cpu_percent_avg) AS process_cpu_percent_avg,
            AVG(r.process_rss_bytes_avg) AS process_rss_bytes_avg,
            MAX(r.process_rss_bytes_peak) AS process_rss_bytes_peak,
            MIN(r.system_available_memory_bytes_min) AS system_available_memory_bytes_min,
            MAX(r.accelerator_memory_bytes_peak) AS accelerator_memory_bytes_peak,
            MAX(r.system_swap_used_bytes_peak) AS system_swap_used_bytes_peak,
            MAX(r.system_swap_delta_bytes) AS system_swap_delta_bytes_max_per_case,
            CASE MAX(CASE r.host_memory_pressure_max
                WHEN 'normal' THEN 1 WHEN 'elevated' THEN 2 WHEN 'critical' THEN 3 END)
                WHEN 1 THEN 'normal' WHEN 2 THEN 'elevated' WHEN 3 THEN 'critical'
            END AS host_memory_pressure_max,
            COUNT(r.system_swap_delta_bytes) AS swap_delta_case_count,
            COUNT(r.host_memory_pressure_max) AS pressure_case_count,
            MAX(r.process_physical_footprint_bytes_peak) AS process_physical_footprint_bytes_peak,
            AVG(r.process_disk_read_bytes_per_second) AS process_disk_read_bytes_per_second_avg,
            MAX(r.process_disk_read_bytes_delta) AS process_disk_read_bytes_delta_max_per_case,
            MAX(r.process_pageins_delta) AS process_pageins_delta_max_per_case,
            COUNT(r.process_disk_read_bytes_delta) AS disk_read_case_count,
            SUM(r.sampling_error_count) AS sampling_error_count
        FROM resource_summaries r
        JOIN v_current_performance_results p
          ON p.run_id = r.run_id
         AND p.model_key = r.model_key
         AND p.capability_id = r.capability_id
        GROUP BY
            r.run_id,
            r.model_key,
            r.capability_id,
            p.execution_signature;
        """
    )
    connection.execute(
        "ALTER TABLE models ADD COLUMN IF NOT EXISTS family VARCHAR"
    )
    connection.execute(
        "ALTER TABLE models ADD COLUMN IF NOT EXISTS parameters_b DOUBLE"
    )
    connection.execute(
        "ALTER TABLE models ADD COLUMN IF NOT EXISTS artifact_size_bytes BIGINT"
    )


def _clear_run(connection: Any, run_id: str) -> None:
    for table in (
        "events",
        "resource_summaries",
        "native_llama_timings",
        "case_metrics",
        "cases",
        "aggregates",
        "benchmark_cells",
        "run_pricing",
        "run_configurations",
        "execution_environments",
        "models",
        "runs",
    ):
        connection.execute(f"DELETE FROM {table} WHERE run_id = ?", [run_id])


def _project_one(connection: Any, run_dir: Path) -> tuple[bool, str]:
    manifest_path = run_dir / "run_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    run = _mapping(manifest.get("run"))
    suite = _mapping(manifest.get("suite"))
    configuration = _mapping(manifest.get("configuration"))
    run_id = _text(run.get("run_id"))
    if not run_id:
        return False, "INVALID"

    capabilities = [
        dict(item) for item in manifest.get("capabilities") or [] if isinstance(item, Mapping)
    ]
    for cap in capabilities:
        cid = _text(cap.get("capability_id"))
        d_ids = [str(d) for d in cap.get("dataset_ids") or []]
        if cap.get("dataset"):
            d_ids.append(str(cap.get("dataset")))
        if cid == "mathematical-reasoning" and any("math-reasoning-controlled-v2" in d for d in d_ids):
            cap["capability_id"] = "mathematical-reasoning-v2"

    models = [
        item for item in manifest.get("models") or [] if isinstance(item, Mapping)
    ]
    signatures = _signature_catalog(manifest)
    model_sigs = _mapping(signatures.get("models"))
    execution_sigs = _mapping(signatures.get("executions"))
    raw_benchmark_sigs = _mapping(signatures.get("benchmarks"))
    benchmark_sigs = dict(raw_benchmark_sigs)
    if "mathematical-reasoning" in benchmark_sigs and "mathematical-reasoning-v2" not in benchmark_sigs:
        benchmark_sigs["mathematical-reasoning-v2"] = benchmark_sigs["mathematical-reasoning"]
    if benchmark_sigs.get("mathematical-reasoning-v2") == "sha256:benchmark:738d15e8d280a7feb3ee7f9fda46cfc9b6c4515af2236f69dde793dbdbe30496":
        benchmark_sigs["mathematical-reasoning-v2"] = CANONICAL_MATH_V2_BENCHMARK_SIG
    execution_environment = _mapping(signatures.get("execution_environment"))

    status = _status(manifest)
    manifest_created_at = _text(manifest.get("created_at_utc"))
    event_started_at, event_completed_at = _run_event_times(run_dir, run_id)
    created_at = event_started_at or manifest_created_at
    completed_at = event_completed_at or manifest_created_at
    primary_by_capability = _primary_metrics(capabilities)
    capability_by_id = {
        _text(item.get("capability_id")): item for item in capabilities
    }

    _clear_run(connection, run_id)
    environment_path = run_dir / "environment.json"
    environment_payload = (
        json.loads(environment_path.read_text(encoding="utf-8"))
        if environment_path.is_file()
        else {}
    )
    pricing_payload = _mapping(_mapping(environment_payload).get("pricing"))

    connection.execute(
        """
        INSERT INTO runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [
            run_id,
            _text(run.get("run_group")),
            str(run_dir),
            created_at,
            completed_at,
            status,
            _text(suite.get("suite_id")),
            _text(suite.get("version")),
            _text(suite.get("profile")),
            int(suite.get("seed") or 0),
            _text(
                manifest.get("git_commit")
                or _mapping(run.get("metadata")).get("git_commit")
            )
            or None,
            sha256_file(manifest_path),
            "VALID",
        ],
    )

    connection.execute(
        """
        INSERT OR REPLACE INTO run_configurations
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [
            run_id,
            _text(configuration.get("configuration_id")) or "default",
            _text(configuration.get("experiment_kind")) or "standard",
            _text(configuration.get("sweep_id")) or None,
            _text(configuration.get("label")) or None,
            _text(configuration.get("changed_dimension")) or None,
            bool(configuration.get("is_baseline", False)),
            json.dumps(configuration.get("inference") or {}, sort_keys=True),
            json.dumps(configuration.get("runtime") or {}, sort_keys=True),
        ],
    )

    if pricing_payload:
        connection.execute(
            """
            INSERT OR REPLACE INTO run_pricing
            VALUES (?, ?, ?, ?, ?)
            """,
            [
                run_id,
                _text(pricing_payload.get("currency")) or None,
                _text(pricing_payload.get("as_of")) or None,
                _text(pricing_payload.get("processing")) or None,
                json.dumps(
                    pricing_payload.get("prices_per_million_tokens") or {},
                    sort_keys=True,
                ),
            ],
        )

    model_sig_by_key: dict[str, str] = {}
    execution_sig_by_key: dict[str, str] = {}
    model_rows = []
    env_rows = []
    for model in models:
        key = _text(model.get("model_key"))
        model_sig = _text(model_sigs.get(key)) or _legacy_model_signature(model)
        execution_sig = (
            _text(execution_sigs.get(key)) or _legacy_execution_signature(model)
        )
        model_sig_by_key[key] = model_sig
        execution_sig_by_key[key] = execution_sig
        model_rows.append(
            [
                run_id,
                key,
                _text(model.get("model_id")),
                _text(model.get("effective_model_id")),
                model_sig,
                execution_sig,
                _text(model.get("runtime_key")),
                _text(model.get("provider_key")),
                _text(model.get("deployment")),
                _text(model.get("quantization")) or None,
                _text(model.get("artifact_format")) or None,
                _text(model.get("family")) or None,
                (
                    float(model.get("parameters_b"))
                    if isinstance(model.get("parameters_b"), (int, float))
                    else None
                ),
                (
                    int(model.get("artifact_size_bytes"))
                    if isinstance(model.get("artifact_size_bytes"), (int, float))
                    else None
                ),
            ]
        )
        env_rows.append(
            [
                run_id,
                execution_sig,
                _text(execution_environment.get("system")) or None,
                _text(execution_environment.get("release")) or None,
                _text(execution_environment.get("machine")) or None,
                _text(execution_environment.get("cpu_model")) or None,
                (
                    int(execution_environment.get("total_memory_bytes"))
                    if isinstance(
                        execution_environment.get("total_memory_bytes"),
                        (int, float),
                    )
                    else None
                ),
            ]
        )
    if model_rows:
        connection.executemany(
            """
            INSERT INTO models (
                run_id, model_key, model_id, effective_model_id,
                model_signature, execution_signature, runtime_key,
                provider_key, deployment, quantization, artifact_format,
                family, parameters_b, artifact_size_bytes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            model_rows,
        )
    if env_rows:
        connection.executemany(
            """
            INSERT OR REPLACE INTO execution_environments
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            env_rows,
        )

    aggregate_records = _read_aggregates(run_dir, run_id)
    agg_rows = []
    for aggregate in aggregate_records:
        value = aggregate.get("value")
        cid = _text(aggregate.get("capability_id"))
        if cid == "mathematical-reasoning" and "mathematical-reasoning-v2" in capability_by_id:
            cid = "mathematical-reasoning-v2"
        agg_rows.append(
            [
                run_id,
                _text(aggregate.get("model_key")),
                cid,
                _text(aggregate.get("metric")),
                float(value) if isinstance(value, (int, float)) else None,
                int(aggregate.get("sample_count") or 0),
                int(aggregate.get("failure_count") or 0),
                bool(aggregate.get("primary")),
            ]
        )
    if agg_rows:
        connection.executemany(
            "INSERT INTO aggregates VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            agg_rows,
        )

    report_indices = _read_report_indices(run_dir, run_id)
    index_by_cell = {}
    for item in report_indices:
        mkey = _text(item.get("model_key"))
        cid = _text(item.get("capability_id"))
        if cid == "mathematical-reasoning" and "mathematical-reasoning-v2" in capability_by_id:
            cid = "mathematical-reasoning-v2"
        index_by_cell[(mkey, cid)] = item
    cell_rows = []
    for model in models:
        model_key = _text(model.get("model_key"))
        for capability_id, capability in capability_by_id.items():
            index = index_by_cell.get((model_key, capability_id), {})
            primary_metric = primary_by_capability.get(capability_id, "")
            primary_records = [
                item
                for item in aggregate_records
                if _text(item.get("model_key")) == model_key
                and (
                    _text(item.get("capability_id")) == capability_id
                    or (
                        capability_id == "mathematical-reasoning-v2"
                        and _text(item.get("capability_id")) == "mathematical-reasoning"
                    )
                )
                and _text(item.get("metric")) == primary_metric
            ]
            primary = primary_records[-1] if primary_records else {}
            benchmark_sig = (
                _text(benchmark_sigs.get(capability_id))
                or _legacy_benchmark_signature(manifest, capability)
            )
            case_count = len(index.get("cases") or [])
            cell_status = (
                "COMPLETED"
                if primary
                and int(index.get("failure_count") or 0) == 0
                and (status == "COMPLETED" or case_count > 0)
                else "PARTIAL"
            )
            value = primary.get("value")
            cell_rows.append(
                [
                    run_id,
                    model_key,
                    model_sig_by_key[model_key],
                    benchmark_sig,
                    execution_sig_by_key[model_key],
                    capability_id,
                    _text(capability.get("task_id")),
                    _text(suite.get("profile")),
                    int(primary.get("sample_count") or len(index.get("cases") or [])),
                    int(index.get("failure_count") or primary.get("failure_count") or 0),
                    cell_status,
                    primary_metric,
                    float(value) if isinstance(value, (int, float)) else None,
                    _text(_mapping(capability.get("comparison")).get("metric"))
                    or None,
                    (
                        float(_mapping(capability.get("comparison")).get("practical_delta"))
                        if isinstance(
                            _mapping(capability.get("comparison")).get("practical_delta"),
                            (int, float),
                        )
                        else None
                    ),
                    completed_at,
                ]
            )
    if cell_rows:
        connection.executemany(
            """
            INSERT INTO benchmark_cells
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            cell_rows,
        )

    partial_cells = connection.execute(
        """
        SELECT COUNT(*)
        FROM benchmark_cells
        WHERE run_id = ?
          AND status <> 'COMPLETED'
        """,
        [run_id],
    ).fetchone()[0]
    if partial_cells:
        connection.execute(
            "UPDATE runs SET status = 'PARTIAL' WHERE run_id = ?",
            [run_id],
        )

    case_rows = []
    case_metric_rows = []
    timing_rows = []
    for raw_item, evaluation_item in _read_case_records(run_dir, run_id):
        raw_record = _mapping(raw_item.get("record"))
        evaluation_record = _mapping(evaluation_item.get("record"))
        metadata = _mapping(raw_item.get("metadata"))
        model_key = _text(metadata.get("model_key"))
        raw_cid = _text(metadata.get("capability_id"))
        raw_did = _text(metadata.get("dataset_id"))
        if raw_cid == "mathematical-reasoning" and (
            raw_did == "math-reasoning-controlled-v2"
            or "mathematical-reasoning-v2" in capability_by_id
        ):
            capability_id = "mathematical-reasoning-v2"
        else:
            capability_id = raw_cid
        capability = capability_by_id.get(capability_id, {})
        meta_sig = _text(metadata.get("benchmark_signature"))
        if meta_sig == "sha256:benchmark:738d15e8d280a7feb3ee7f9fda46cfc9b6c4515af2236f69dde793dbdbe30496":
            meta_sig = CANONICAL_MATH_V2_BENCHMARK_SIG
        benchmark_sig = (
            _text(benchmark_sigs.get(capability_id))
            or meta_sig
            or _legacy_benchmark_signature(manifest, capability)
        )
        model_sig = (
            _text(metadata.get("model_signature"))
            or model_sig_by_key.get(model_key, "")
        )
        execution_sig = (
            _text(metadata.get("execution_signature"))
            or execution_sig_by_key.get(model_key, "")
        )
        case_id = _text(raw_item.get("case_id"))
        attempt = int(raw_item.get("attempt") or 0)
        case_rows.append(
            [
                run_id,
                case_id,
                attempt,
                model_key,
                model_sig,
                benchmark_sig,
                execution_sig,
                capability_id,
                _text(metadata.get("dataset_id")),
                _text(metadata.get("sample_id")),
                _text(metadata.get("case_family")) or None,
                _text(metadata.get("difficulty")) or None,
                _text(metadata.get("challenge_type")) or None,
                bool(raw_record.get("valid")),
                bool(evaluation_record.get("valid")),
                json.dumps(
                    evaluation_record.get("expected"),
                    sort_keys=True,
                    ensure_ascii=False,
                ),
                json.dumps(
                    evaluation_record.get("prediction"),
                    sort_keys=True,
                    ensure_ascii=False,
                ),
                float(raw_record.get("latency_ms") or 0.0),
                raw_record.get("input_tokens"),
                raw_record.get("cached_input_tokens"),
                raw_record.get("output_tokens"),
                raw_record.get("estimated_cost_usd"),
                _text(raw_record.get("error_kind")) or None,
                "raw.jsonl",
                "evaluation.jsonl",
            ]
        )
        native = _mapping(_mapping(raw_record.get("metadata")).get("native_llama_timings"))
        if native.get("source") == "llama.cpp:response.timings":
            timing_rows.append([
                run_id, case_id, attempt, model_key, capability_id, native["source"],
                native.get("prefill_ms"), native.get("decode_ms"),
                native.get("prefill_tokens_per_second"), native.get("decode_tokens_per_second"),
                native.get("cached_prompt_tokens"), native.get("processed_prompt_tokens"),
                native.get("generated_tokens"),
            ])
        for metric in evaluation_record.get("metrics") or []:
            if not isinstance(metric, Mapping):
                continue
            value = metric.get("value")
            case_metric_rows.append(
                [
                    run_id,
                    case_id,
                    attempt,
                    _text(metric.get("name")),
                    float(value)
                    if isinstance(value, (int, float, bool))
                    else None,
                    bool(metric.get("primary")),
                ]
            )
    if case_rows:
        connection.executemany(
            """
            INSERT INTO cases VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )
            """,
            case_rows,
        )
    if case_metric_rows:
        connection.executemany(
            "INSERT INTO case_metrics VALUES (?, ?, ?, ?, ?, ?)",
            case_metric_rows,
        )

    if timing_rows:
        connection.executemany(
            "INSERT INTO native_llama_timings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            timing_rows,
        )

    resource_rows = []
    for item in _read_resource_summaries(run_dir, run_id):
        metadata = _mapping(item.get("metadata"))
        summary = _mapping(item.get("summary"))
        cid = _text(metadata.get("capability_id"))
        if cid == "mathematical-reasoning" and "mathematical-reasoning-v2" in capability_by_id:
            cid = "mathematical-reasoning-v2"
        resource_rows.append(
            [
                run_id,
                _text(item.get("case_id")),
                int(item.get("attempt") or 0),
                _text(metadata.get("model_key")),
                _text(metadata.get("model_signature")) or None,
                _text(metadata.get("execution_signature")) or None,
                cid,
                _text(metadata.get("runtime_key")) or None,
                _text(summary.get("source")) or None,
                _text(summary.get("scope")) or None,
                int(summary.get("sample_count") or 0),
                summary.get("sample_interval_ms"),
                summary.get("process_cpu_percent_avg"),
                summary.get("process_rss_bytes_avg"),
                summary.get("process_rss_bytes_peak"),
                summary.get("system_available_memory_bytes_min"),
                summary.get("accelerator_memory_bytes_peak"),
                int(summary.get("sampling_error_count") or 0),
                summary.get("system_swap_used_bytes_peak"),
                summary.get("system_swap_delta_bytes"),
                summary.get("host_memory_pressure_max")
                if summary.get("host_memory_pressure_max") in ("normal", "elevated", "critical")
                else None,
                summary.get("process_physical_footprint_bytes_peak"),
                summary.get("process_disk_read_bytes_delta"),
                summary.get("process_disk_read_bytes_per_second"),
                summary.get("process_pageins_delta"),
            ]
        )
    if resource_rows:
        connection.executemany(
            """
            INSERT INTO resource_summaries (
                run_id, case_id, attempt, model_key, model_signature,
                execution_signature, capability_id, runtime_key, source, scope,
                sample_count, sample_interval_ms, process_cpu_percent_avg,
                process_rss_bytes_avg, process_rss_bytes_peak,
                system_available_memory_bytes_min, accelerator_memory_bytes_peak,
                sampling_error_count, system_swap_used_bytes_peak,
                system_swap_delta_bytes, host_memory_pressure_max,
                process_physical_footprint_bytes_peak, process_disk_read_bytes_delta,
                process_disk_read_bytes_per_second, process_pageins_delta
            ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )
            """,
            resource_rows,
        )

    event_rows = []
    for event in read_jsonl_records(run_dir / "events.jsonl"):
        metadata = _mapping(event.get("metadata"))
        event_run_id = _text(event.get("run_id") or metadata.get("run_id"))
        if event_run_id != run_id:
            continue
        cid = _text(event.get("capability_id") or metadata.get("capability_id"))
        if cid == "mathematical-reasoning" and "mathematical-reasoning-v2" in capability_by_id:
            cid = "mathematical-reasoning-v2"
        event_rows.append(
            [
                run_id,
                _text(event.get("event_id")) or None,
                _text(event.get("event_type") or event.get("event")),
                _text(event.get("timestamp_utc")),
                _text(event.get("model_key") or metadata.get("model_key")) or None,
                cid or None,
                _text(event.get("dataset_id") or metadata.get("dataset_id")) or None,
                _text(event.get("sample_id") or metadata.get("sample_id")) or None,
                _text(event.get("case_id") or metadata.get("case_id")) or None,
                event.get("attempt") or metadata.get("attempt"),
                _text(event.get("status")) or None,
                event.get("duration_ms"),
                _text(event.get("error_type")) or None,
                _text(event.get("error_message")) or None,
                json.dumps(metadata, sort_keys=True),
            ]
        )
    if event_rows:
        connection.executemany(
            "INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            event_rows,
        )

    return True, "VALID"


def project_results(
    *,
    results_root: Path,
    database_path: Path | None = None,
    rebuild: bool = False,
    run_dirs: tuple[Path, ...] | None = None,
) -> ProjectionSummary:
    results_root = results_root.resolve()
    database_path = (
        database_path.resolve()
        if database_path is not None
        else results_root / "analytics" / "benchmark.duckdb"
    )
    database_path.parent.mkdir(parents=True, exist_ok=True)
    if rebuild and database_path.exists():
        database_path.unlink()

    duckdb = _duckdb()
    connection = duckdb.connect(str(database_path))
    discovered = (
        sorted({path.resolve() for path in run_dirs})
        if run_dirs is not None
        else _run_dirs(results_root)
    )
    projected = 0
    quarantined = 0
    skipped = 0
    try:
        _create_schema(connection)
        for run_dir in discovered:
            manifest_path = run_dir / "run_manifest.json"
            if not manifest_path.is_file():
                quarantined += 1
                continue
            try:
                manifest = json.loads(
                    manifest_path.read_text(encoding="utf-8")
                )
                run_id = _text(_mapping(manifest.get("run")).get("run_id"))
                manifest_checksum = sha256_file(manifest_path)
                existing = (
                    connection.execute(
                        """
                        SELECT manifest_checksum
                        FROM runs
                        WHERE run_id = ?
                        """,
                        [run_id],
                    ).fetchone()
                    if run_id
                    else None
                )
                if (
                    not rebuild
                    and existing is not None
                    and existing[0] == manifest_checksum
                ):
                    skipped += 1
                    continue
                connection.execute("BEGIN TRANSACTION")
                ok, _ = _project_one(connection, run_dir)
                connection.execute("COMMIT")
            except (OSError, ValueError, TypeError, json.JSONDecodeError):
                with contextlib.suppress(duckdb.Error):
                    connection.execute("ROLLBACK")
                quarantined += 1
                continue
            if ok:
                projected += 1
            else:
                skipped += 1
        connection.execute("CHECKPOINT")
    finally:
        connection.close()

    manifest_path = database_path.parent / "projection_manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "schema_version": "1",
                "database": str(database_path),
                "discovered_runs": len(discovered),
                "projected_runs": projected,
                "skipped_runs": skipped,
                "quarantined_runs": quarantined,
            },
            indent=2,
            sort_keys=True,
        ),
        encoding="utf-8",
    )
    return ProjectionSummary(
        database_path=str(database_path),
        discovered_runs=len(discovered),
        projected_runs=projected,
        skipped_runs=skipped,
        quarantined_runs=quarantined,
    )
