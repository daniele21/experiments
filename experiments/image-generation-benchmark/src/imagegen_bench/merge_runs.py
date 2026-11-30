from __future__ import annotations

import csv
import json
import shutil
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from benchmark_core import append_csv_records, create_run_identity, write_environment_manifest


def _parse_json_object(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _extend_unique(target: list[str], items: Sequence[str]) -> None:
    for item in items:
        value = str(item).strip()
        if value and value not in target:
            target.append(value)


def merge_benchmark_runs(
    run_dirs: Sequence[Path],
    *,
    output_dir: Path,
    run_group: str = "imagegen-merged-comparison",
) -> dict[str, Any]:
    """Combine multiple completed benchmark runs into one self-contained comparison run."""
    if len(run_dirs) < 2:
        raise ValueError("merge_benchmark_runs requires at least two run directories")

    loaded_runs: list[tuple[Path, dict[str, Any], list[dict[str, str]]]] = []
    for run_dir in run_dirs:
        manifest_path = run_dir / "manifest.json"
        evidence_path = run_dir / "evidence.csv"
        if not manifest_path.is_file() or not evidence_path.is_file():
            raise FileNotFoundError(
                f"Run directory {run_dir} must contain manifest.json and evidence.csv"
            )
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        with evidence_path.open("r", encoding="utf-8", newline="") as handle:
            rows = list(csv.DictReader(handle))
        loaded_runs.append((run_dir, manifest, rows))

    first_manifest = loaded_runs[0][1]
    first_params = dict(first_manifest.get("parameters") or {})
    suite_id = str(first_manifest.get("suite") or "imagegen-core-v1")

    identity = create_run_identity(
        run_group=run_group,
        suite=suite_id,
        runner_location="experiments/image-generation-benchmark",
    )
    new_run_dir = output_dir / identity.run_id
    new_run_dir.mkdir(parents=True, exist_ok=True)
    evidence_path = new_run_dir / "evidence.csv"

    model_keys: list[str] = []
    prompt_ids: list[str] = []
    resolved_models: dict[str, list[str]] = {}
    model_generation: dict[str, Any] = {}
    benchmark_mapping: dict[str, Any] = {}
    source_run_ids: list[str] = []

    deduped_rows: dict[tuple[str, str, int], tuple[Path, dict[str, str]]] = {}

    for run_dir, manifest, rows in loaded_runs:
        source_run_ids.append(str(manifest.get("run_id") or run_dir.name))
        params = dict(manifest.get("parameters") or {})
        _extend_unique(model_keys, (manifest.get("requested_models") or {}).get("model_keys") or [])
        _extend_unique(prompt_ids, params.get("prompt_ids") or [])

        for provider_key, model_ids in (manifest.get("resolved_models") or {}).items():
            bucket = resolved_models.setdefault(str(provider_key), [])
            _extend_unique(bucket, model_ids or [])

        for key, value in (params.get("model_generation") or {}).items():
            model_generation[str(key)] = value
        for key, value in (params.get("benchmark_mapping") or {}).items():
            benchmark_mapping[str(key)] = dict(value) if isinstance(value, dict) else value

        for row in rows:
            model_key = str(row.get("model_key") or "").strip()
            prompt_id = str(row.get("prompt_id") or "").strip()
            sample_index = int(row.get("sample_index") or 0)
            if not model_key or not prompt_id:
                continue
            _extend_unique(model_keys, [model_key])
            _extend_unique(prompt_ids, [prompt_id])

            provider_meta = _parse_json_object(row.get("provider_metadata"))
            imagesr_meta = provider_meta.get("kandinsky_imagesr")
            if isinstance(imagesr_meta, dict) and imagesr_meta.get("base_model_key"):
                mapping_entry = benchmark_mapping.setdefault(model_key, {})
                if isinstance(mapping_entry, dict):
                    mapping_entry["base_model"] = str(imagesr_meta["base_model_key"])

            deduped_rows[(model_key, prompt_id, sample_index)] = (run_dir, dict(row))

    if not deduped_rows:
        raise ValueError("No valid benchmark rows found across source runs")

    write_environment_manifest(
        new_run_dir / "manifest.json",
        run_group=identity.run_group,
        suite=suite_id,
        runner_location=identity.runner_location,
        requested_models={"model_keys": model_keys},
        resolved_models=resolved_models,
        parameters={
            "profile": first_params.get("profile") or "merged",
            "seed": first_params.get("seed"),
            "outputs_per_prompt": first_params.get("outputs_per_prompt", 1),
            "prompt_ids": prompt_ids,
            "source_run_ids": source_run_ids,
            "model_generation": model_generation,
            "benchmark_mapping": benchmark_mapping,
        },
        pricing={},
        packages=("openai", "google-genai"),
    )

    model_order = {key: idx for idx, key in enumerate(model_keys)}
    prompt_order = {pid: idx for idx, pid in enumerate(prompt_ids)}
    ordered_items = sorted(
        deduped_rows.items(),
        key=lambda item: (
            model_order.get(item[0][0], len(model_order)),
            prompt_order.get(item[0][1], len(prompt_order)),
            item[0][2],
        ),
    )

    merged_rows: list[dict[str, Any]] = []
    for (_, _, _), (src_run_dir, row) in ordered_items:
        row["run_id"] = identity.run_id
        rel_artifact = str(row.get("artifact_path") or "").strip()
        if rel_artifact:
            src_artifact = (src_run_dir / rel_artifact).resolve()
            if src_artifact.is_file():
                dst_artifact = new_run_dir / rel_artifact
                dst_artifact.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_artifact, dst_artifact)
        merged_rows.append(row)

    append_csv_records(merged_rows, evidence_path)
    return {
        "run_id": identity.run_id,
        "run_dir": str(new_run_dir),
        "rows_written": len(merged_rows),
        "models": model_keys,
    }
