from __future__ import annotations

import csv
import json
import os
import shutil
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from benchmark_core import (
    ArtifactStore,
    BenchmarkArm,
    ContentPart,
    GenerationConfig,
    InferenceRequest,
    MediaRef,
    append_csv_records,
    create_run_identity,
    execute_arm,
    write_environment_manifest,
)

from imagegen_bench.providers.kandinsky_imagesr import (
    KandinskyImageSRProvider,
    resolve_kandinsky_imagesr_weights,
)

RefinerFactory = Callable[
    [ArtifactStore, Mapping[str, Any], Mapping[str, str]],
    KandinskyImageSRProvider,
]


def _default_refiner_factory(
    store: ArtifactStore,
    generation_options: Mapping[str, Any],
    environ: Mapping[str, str],
) -> KandinskyImageSRProvider:
    weights_path = resolve_kandinsky_imagesr_weights(
        generation_options=generation_options,
        environ=environ,
        model_path_env="KANDINSKY_IMAGESR_GGUF_PATH",
    )
    return KandinskyImageSRProvider(
        model_id="kandinskylab/Kandinsky-ImageSR-2.0-GGUF",
        weights_path=weights_path,
        artifact_store=store,
        generation_options=generation_options,
    )


def _guess_mime_type(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in {".jpg", ".jpeg"}:
        return "image/jpeg"
    if suffix == ".webp":
        return "image/webp"
    return "image/png"


def refine_existing_run(
    source_run_dir: Path,
    *,
    output_dir: Path,
    environ: Mapping[str, str] | None = None,
    model_keys: Sequence[str] | None = None,
    creativity: int = 4,
    upscale_factor: int = 1,
    device: str = "auto",
    weights_path: Path | None = None,
    arm_suffix: str | None = None,
    refiner_factory: RefinerFactory = _default_refiner_factory,
) -> dict[str, Any]:
    """Create a self-contained comparison run adding Kandinsky ImageSR arms to an existing run."""
    resolved_suffix = arm_suffix if arm_suffix is not None else f"+kandinsky-sr-x{int(upscale_factor)}"
    env = os.environ if environ is None else environ
    manifest = json.loads((source_run_dir / "manifest.json").read_text(encoding="utf-8"))
    with (source_run_dir / "evidence.csv").open("r", encoding="utf-8", newline="") as handle:
        source_rows = list(csv.DictReader(handle))

    selected_filter = set(model_keys) if model_keys else None
    filtered_rows = [
        row for row in source_rows
        if selected_filter is None or row.get("model_key") in selected_filter
    ]
    if not filtered_rows:
        raise ValueError(f"No matching rows found in {source_run_dir}")

    suite_id = str(manifest.get("suite") or "imagegen-core-v1")
    params = dict(manifest.get("parameters") or {})
    profile_id = str(params.get("profile") or "refined")
    identity = create_run_identity(
        run_group=f"{suite_id}-{profile_id}-imagesr",
        suite=suite_id,
        runner_location="experiments/image-generation-benchmark",
    )
    run_dir = output_dir / identity.run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    evidence_path = run_dir / "evidence.csv"

    generation_options: dict[str, Any] = {
        "upscale_factor": int(upscale_factor),
        "creativity": int(creativity),
        "device": device,
        "output_format": "png",
        "weights_path": str(
            weights_path
            or "~/.lmstudio/models/kandinskylab/Kandinsky-ImageSR-2.0-GGUF/Kandinsky-ImageSR-2.0-x1-Q8_0.gguf"
        ),
    }

    base_model_keys: list[str] = []
    for row in filtered_rows:
        key = str(row.get("model_key") or "")
        if key and key not in base_model_keys:
            base_model_keys.append(key)

    refined_model_keys = [f"{key}{resolved_suffix}" for key in base_model_keys]
    all_model_keys = [*base_model_keys, *refined_model_keys]

    resolved_models = dict(manifest.get("resolved_models") or {})
    resolved_models.setdefault("kandinsky-imagesr", []).append(
        "kandinskylab/Kandinsky-ImageSR-2.0-GGUF"
    )
    model_generation = dict(params.get("model_generation") or {})
    benchmark_mapping = dict(params.get("benchmark_mapping") or {})
    for base_key, refined_key in zip(base_model_keys, refined_model_keys, strict=True):
        model_generation[refined_key] = dict(generation_options)
        benchmark_mapping[refined_key] = {
            **dict(benchmark_mapping.get(base_key) or {}),
            "runtime": "kandinsky-image-sr",
            "quantization": "Q8_0",
            "upscale_factor": int(upscale_factor),
            "creativity": int(creativity),
            "base_model": base_key,
        }

    write_environment_manifest(
        run_dir / "manifest.json",
        run_group=identity.run_group,
        suite=suite_id,
        runner_location=identity.runner_location,
        requested_models={"model_keys": all_model_keys},
        resolved_models=resolved_models,
        parameters={
            **params,
            "source_run_id": manifest.get("run_id") or source_run_dir.name,
            "model_generation": model_generation,
            "benchmark_mapping": benchmark_mapping,
        },
        pricing={},
        packages=("openai", "google-genai"),
    )

    copied_rows: list[dict[str, Any]] = []
    valid_sources: list[tuple[dict[str, Any], Path]] = []
    for row in filtered_rows:
        updated = dict(row)
        updated["run_id"] = identity.run_id
        rel_artifact = str(row.get("artifact_path") or "")
        if rel_artifact:
            src_artifact = (source_run_dir / rel_artifact).resolve()
            if src_artifact.is_file():
                dst_artifact = run_dir / rel_artifact
                dst_artifact.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_artifact, dst_artifact)
                if str(row.get("valid")).lower() == "true":
                    valid_sources.append((updated, dst_artifact))
        copied_rows.append(updated)

    append_csv_records(copied_rows, evidence_path)

    refined_rows: list[dict[str, Any]] = []
    providers_by_arm: dict[str, KandinskyImageSRProvider] = {}
    shared_pipeline_provider: KandinskyImageSRProvider | None = None

    for source_row, source_image_path in valid_sources:
        base_key = str(source_row["model_key"])
        refined_key = f"{base_key}{resolved_suffix}"
        if refined_key not in providers_by_arm:
            store = ArtifactStore(run_dir / "artifacts" / refined_key)
            provider = refiner_factory(store, generation_options, env)
            if shared_pipeline_provider is not None and provider._pipeline is None:
                provider._pipeline = shared_pipeline_provider._pipeline
                provider._resolved_device = shared_pipeline_provider._resolved_device
            providers_by_arm[refined_key] = provider
        else:
            provider = providers_by_arm[refined_key]

        prompt_id = str(source_row.get("prompt_id") or "")
        sample_index = int(source_row.get("sample_index") or 0)
        category = str(source_row.get("category") or "refinement")
        prompt_text = str(source_row.get("prompt") or "")
        source_sha = str(source_row.get("artifact_sha256") or ("0" * 64))
        source_artifact_id = str(source_row.get("artifact_id") or f"{base_key}-{prompt_id}")

        request = InferenceRequest(
            request_id=f"{refined_key}-{prompt_id}-r{sample_index}",
            content=(
                ContentPart(
                    kind="image",
                    media=MediaRef(
                        media_id=source_artifact_id,
                        media_type="image",
                        location=str(source_image_path),
                        mime_type=_guess_mime_type(source_image_path),
                        sha256=source_sha,
                    ),
                ),
            ),
            generation=GenerationConfig(),
            task_metadata={
                "prompt": prompt_text,
                "base_model_key": base_key,
                "source_artifact_id": source_artifact_id,
            },
        )
        arm = BenchmarkArm(
            model_key=refined_key,
            task_id=category,
            metadata={"prompt_id": prompt_id, "sample_index": sample_index},
        )
        execution = execute_arm(arm, lambda p=provider, req=request: p.generate(req))
        if shared_pipeline_provider is None and provider._pipeline is not None:
            shared_pipeline_provider = provider

        row: dict[str, Any] = {
            "run_id": identity.run_id,
            "model_key": refined_key,
            "model_id": "kandinskylab/Kandinsky-ImageSR-2.0-GGUF",
            "provider_id": "kandinsky-imagesr",
            "prompt_id": prompt_id,
            "category": category,
            "prompt": prompt_text,
            "sample_index": sample_index,
            "seed_requested": source_row.get("seed_requested") or None,
            "seed_effective": source_row.get("seed_effective") or None,
            "valid": False,
            "latency_ms": execution.elapsed_s * 1000,
            "artifact_id": "",
            "artifact_path": "",
            "artifact_sha256": "",
            "error_kind": execution.error_type or "runner",
            "error_message": execution.error_message or "",
            "generation_config": json.dumps(generation_options, sort_keys=True),
            "provider_metadata": "{}",
        }
        if execution.succeeded and execution.value is not None:
            result = execution.value
            artifact = result.output_artifacts[0] if result.output_artifacts else None
            rel_path = ""
            if artifact is not None:
                try:
                    rel_path = str(Path(artifact.path).resolve().relative_to(run_dir.resolve()))
                except ValueError:
                    rel_path = artifact.path
            row.update({
                "model_id": result.model_id,
                "provider_id": result.provider_id,
                "valid": result.valid,
                "latency_ms": result.latency_ms,
                "artifact_id": artifact.artifact_id if artifact else "",
                "artifact_path": rel_path,
                "artifact_sha256": artifact.sha256 if artifact else "",
                "error_kind": result.error.kind if result.error else "",
                "error_message": result.error.message if result.error else "",
                "provider_metadata": json.dumps(dict(result.metadata), sort_keys=True, default=str),
            })
        refined_rows.append(row)
        append_csv_records([row], evidence_path)

    return {
        "run_id": identity.run_id,
        "run_dir": str(run_dir),
        "base_rows": len(copied_rows),
        "refined_rows": len(refined_rows),
        "valid_refined": sum(bool(row["valid"]) for row in refined_rows),
    }
