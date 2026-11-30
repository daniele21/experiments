from __future__ import annotations

import json
import time
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from benchmark_core import (
    ArtifactStore,
    BenchmarkArm,
    ContentPart,
    GenerationConfig,
    InferenceRequest,
    MediaRef,
    OutputArtifact,
    append_csv_records,
    create_run_identity,
    execute_arm,
    write_environment_manifest,
)

from imagegen_bench.config import ResolvedImageModel
from imagegen_bench.planning import ImageRunPlan
from imagegen_bench.provider_factory import create_image_provider

ProviderFactory = Callable[
    [ResolvedImageModel, ArtifactStore, Mapping[str, str]],
    Any,
]


def _relative_artifact_path(run_dir: Path, artifact_path: str) -> str:
    if not artifact_path:
        return ""
    path = Path(artifact_path)
    try:
        return str(path.resolve().relative_to(run_dir.resolve()))
    except ValueError:
        return artifact_path


def _default_provider_factory(
    model: ResolvedImageModel,
    store: ArtifactStore,
    environ: Mapping[str, str],
) -> Any:
    return create_image_provider(model, artifact_store=store, environ=environ)


def _requested_seed(
    model: ResolvedImageModel,
    plan: ImageRunPlan,
    sample_index: int,
) -> int | None:
    # Local Korgis supports deterministic seed input; cloud and SR refiner
    # providers do not promise equivalent seed semantics.
    if model.provider_type == "korgis-image":
        return plan.seed + sample_index
    return None


def _media_ref_for_artifact(artifact: OutputArtifact) -> MediaRef:
    return MediaRef(
        media_id=artifact.artifact_id,
        media_type="image",
        location=artifact.path,
        mime_type=artifact.mime_type,
        sha256=artifact.sha256,
        width=artifact.width,
        height=artifact.height,
    )


def _base_row(
    *,
    run_id: str,
    model: ResolvedImageModel,
    prompt_id: str,
    category: str,
    prompt_text: str,
    sample_index: int,
    requested_seed: int | None,
    latency_ms: float,
    error_kind: str,
    error_message: str,
) -> dict[str, Any]:
    return {
        "run_id": run_id,
        "model_key": model.model_key,
        "model_id": model.model_id,
        "provider_id": model.provider_key,
        "prompt_id": prompt_id,
        "category": category,
        "prompt": prompt_text,
        "sample_index": sample_index,
        "seed_requested": requested_seed,
        "seed_effective": None,
        "valid": False,
        "latency_ms": latency_ms,
        "artifact_id": "",
        "artifact_path": "",
        "artifact_sha256": "",
        "error_kind": error_kind,
        "error_message": error_message,
        "generation_config": json.dumps(dict(model.generation), sort_keys=True),
        "provider_metadata": "{}",
    }


def execute_run_plan(
    plan: ImageRunPlan,
    *,
    output_dir: Path,
    environ: Mapping[str, str],
    provider_factory: ProviderFactory = _default_provider_factory,
    checkpoint: bool = False,
    resume_dir: Path | None = None,
) -> list[dict[str, Any]]:
    if resume_dir is not None and not checkpoint:
        raise ValueError('resume requires checkpoint mode')
    identity = create_run_identity(
        run_group=f"{plan.suite_id}-{plan.profile_id}",
        suite=plan.suite_id,
        runner_location="experiments/image-generation-benchmark",
    )
    run_dir = resume_dir.resolve() if resume_dir else output_dir / identity.run_id
    if resume_dir is not None and not (run_dir / 'manifest.json').is_file():
        raise ValueError('resume requires an existing checkpointed run')
    run_dir.mkdir(parents=True, exist_ok=not checkpoint or resume_dir is not None)
    run_id = run_dir.name
    if checkpoint:
        import fcntl

        from imagegen_bench.checkpoint import plan_digest
        if any(m.base_model_key and m.base_model_key not in {a.model_key for a in plan.models}
               for m in plan.models):
            raise ValueError("checkpoint mode requires explicit source arms")
        lock = (run_dir / ".efficiency.lock").open("a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            lock.close()
            raise RuntimeError("run already active") from None
    else:
        lock = None
    try:
        evidence_path = run_dir / "evidence.csv"
        rows: list[dict[str, Any]] = []

        resolved_models: dict[str, list[str]] = {}
        for model in plan.models:
            resolved_models.setdefault(model.provider_key, []).append(model.model_id)

        # Materialize provenance before provider startup or any paid/long inference.
        if resume_dir is None:
            write_environment_manifest(
                run_dir / "manifest.json",
                run_group=identity.run_group,
                suite=plan.suite_id,
                runner_location=identity.runner_location,
                requested_models={"model_keys": [model.model_key for model in plan.models]},
                resolved_models=resolved_models,
                parameters={
                    "profile": plan.profile_id,
                    "seed": plan.seed,
                    "outputs_per_prompt": plan.outputs_per_prompt,
                    "prompt_ids": [prompt.prompt_id for prompt in plan.prompts],
                    "model_generation": {
                        model.model_key: dict(model.generation)
                        for model in plan.models
                    },
                    "benchmark_mapping": {
                        model.model_key: dict(model.benchmark_mapping)
                        for model in plan.models
                    },
                },
                pricing={},
                packages=("openai", "google-genai"),
            )

        generated_artifacts: dict[tuple[str, str, int], OutputArtifact] = {}
        failed_base_errors: dict[tuple[str, str, int], str] = {}
        lazy_base_providers: dict[str, Any] = {}
        if checkpoint:
            from imagegen_bench.checkpoint import atomic_csv, restore_rows
            if resume_dir is not None:
                rows, generated_artifacts, failed_base_errors = restore_rows(run_dir, plan)
            else:
                (run_dir / "efficiency-plan.sha256").write_text(plan_digest(plan)+"\n")
            print(f"run={run_dir} resumed_rows={len(rows)}", flush=True)
        completed = {(r["model_key"], r["prompt_id"], int(r["sample_index"])) for r in rows}
        total = len(plan.models) * len(plan.prompts) * plan.outputs_per_prompt
        initial = len(rows)
        started = time.monotonic()

        def persist(row: dict[str, Any]) -> None:
            rows.append(row)
            if checkpoint:
                atomic_csv(evidence_path, rows)
                done = len(rows) - initial
                eta = (time.monotonic()-started)/done*(total-len(rows))
                print(f"{len(rows)}/{total} {row['model_key']} {row['prompt_id']} "
                      f"valid={row['valid']} ETA {eta:.0f}s", flush=True)
            else:
                append_csv_records([row], evidence_path)

        # Execute standalone models before derived/refiner arms so shared base
        # outputs can be reused directly without duplicate base inference.
        execution_models = [
            *[model for model in plan.models if model.base_model_key is None],
            *[model for model in plan.models if model.base_model_key is not None],
        ]

        def _resolve_source_artifact(
            model: ResolvedImageModel,
            *,
            prompt_id: str,
            prompt_text: str,
            category: str,
            sample_index: int,
        ) -> tuple[OutputArtifact | None, str | None]:
            base_key = model.base_model_key
            assert base_key is not None
            cache_key = (base_key, prompt_id, sample_index)
            if cache_key in generated_artifacts:
                return generated_artifacts[cache_key], None
            if cache_key in failed_base_errors:
                return None, failed_base_errors[cache_key]
            if model.base_model is None:
                return None, f"Missing resolved base_model {base_key!r}"

            base_model = model.base_model
            if base_key not in lazy_base_providers:
                base_store = ArtifactStore(run_dir / "artifacts" / f"_base_{base_key}")
                lazy_base_providers[base_key] = provider_factory(base_model, base_store, environ)
            base_provider = lazy_base_providers[base_key]

            base_seed = _requested_seed(base_model, plan, sample_index)
            base_request = InferenceRequest(
                request_id=f"{base_key}-{prompt_id}-r{sample_index}",
                input=prompt_text,
                generation=GenerationConfig(seed=base_seed),
            )
            base_arm = BenchmarkArm(
                model_key=base_key,
                task_id=category,
                metadata={"prompt_id": prompt_id, "sample_index": sample_index, "base_only": True},
            )
            base_exec = execute_arm(
                base_arm,
                lambda provider=base_provider, req=base_request: provider.generate(req),
            )
            if base_exec.succeeded and base_exec.value is not None:
                base_result = base_exec.value
                if base_result.valid and base_result.output_artifacts:
                    artifact = base_result.output_artifacts[0]
                    generated_artifacts[cache_key] = artifact
                    return artifact, None
                reason = base_result.error.message if base_result.error else "base model returned no image"
            else:
                reason = base_exec.error_message or "base model execution failed"
            full_reason = f"base model {base_key} failed: {reason}"
            failed_base_errors[cache_key] = full_reason
            return None, full_reason

        for model in execution_models:
            if all((model.model_key, p.prompt_id, s) in completed
                   for p in plan.prompts for s in range(plan.outputs_per_prompt)):
                continue
            store = ArtifactStore(run_dir / "artifacts" / model.model_key)
            try:
                provider = provider_factory(model, store, environ)
            except Exception as exc:  # noqa: BLE001 - persist provider initialization failure
                if not checkpoint:
                    raise
                # Do not silently drop unsupported provider arms during preflight.
                for prompt in plan.prompts:
                    for sample_index in range(plan.outputs_per_prompt):
                        key = (model.model_key, prompt.prompt_id, sample_index)
                        if key in completed:
                            continue
                        reason = f"provider initialization failed: {type(exc).__name__}"
                        failed_base_errors[key] = reason
                        persist(_base_row(
                            run_id=run_id, model=model, prompt_id=prompt.prompt_id,
                            category=prompt.category, prompt_text=prompt.prompt,
                            sample_index=sample_index,
                            requested_seed=_requested_seed(model, plan, sample_index),
                            latency_ms=0.0, error_kind="provider", error_message=reason,
                        ))
                continue

            for prompt in plan.prompts:
                for sample_index in range(plan.outputs_per_prompt):
                    if (model.model_key, prompt.prompt_id, sample_index) in completed:
                        continue
                    requested_seed = _requested_seed(model, plan, sample_index)
                    request_id = f"{model.model_key}-{prompt.prompt_id}-r{sample_index}"
                    arm = BenchmarkArm(
                        model_key=model.model_key,
                        task_id=prompt.category,
                        metadata={
                            "prompt_id": prompt.prompt_id,
                            "sample_index": sample_index,
                        },
                    )

                    if model.base_model_key is not None:
                        source_artifact, base_error = _resolve_source_artifact(
                            model,
                            prompt_id=prompt.prompt_id,
                            prompt_text=prompt.prompt,
                            category=prompt.category,
                            sample_index=sample_index,
                        )
                        if source_artifact is None:
                            row = _base_row(
                                run_id=run_id,
                                model=model,
                                prompt_id=prompt.prompt_id,
                                category=prompt.category,
                                prompt_text=prompt.prompt,
                                sample_index=sample_index,
                                requested_seed=requested_seed,
                                latency_ms=0.0,
                                error_kind="provider",
                                error_message=base_error or "base model failed",
                            )
                            persist(row)
                            continue
                        request = InferenceRequest(
                            request_id=request_id,
                            content=(
                                ContentPart(
                                    kind="image",
                                    media=_media_ref_for_artifact(source_artifact),
                                ),
                            ),
                            generation=GenerationConfig(seed=requested_seed),
                            task_metadata={
                                "prompt": prompt.prompt,
                                "base_model_key": model.base_model_key,
                                "source_artifact_id": source_artifact.artifact_id,
                            },
                        )
                    else:
                        request = InferenceRequest(
                            request_id=request_id,
                            input=prompt.prompt,
                            generation=GenerationConfig(seed=requested_seed),
                        )

                    execution = execute_arm(
                        arm,
                        lambda provider=provider, request=request: provider.generate(request),
                    )

                    row = _base_row(
                        run_id=run_id,
                        model=model,
                        prompt_id=prompt.prompt_id,
                        category=prompt.category,
                        prompt_text=prompt.prompt,
                        sample_index=sample_index,
                        requested_seed=requested_seed,
                        latency_ms=execution.elapsed_s * 1000,
                        error_kind=execution.error_type or "runner",
                        error_message=execution.error_message or "",
                    )

                    if execution.succeeded and execution.value is not None:
                        result = execution.value
                        artifact = result.output_artifacts[0] if result.output_artifacts else None
                        metadata = dict(result.metadata)
                        korgis = metadata.get("korgis")
                        if isinstance(korgis, Mapping):
                            row["seed_effective"] = korgis.get("seed")
                        if result.valid and artifact is not None:
                            generated_artifacts[(model.model_key, prompt.prompt_id, sample_index)] = artifact
                        elif not result.valid:
                            error_msg = result.error.message if result.error else "provider returned invalid result"
                            failed_base_errors[(model.model_key, prompt.prompt_id, sample_index)] = (
                                f"base model {model.model_key} failed: {error_msg}"
                            )
                        row.update({
                            "model_id": result.model_id,
                            "provider_id": result.provider_id,
                            "valid": result.valid,
                            "latency_ms": result.latency_ms,
                            "artifact_id": artifact.artifact_id if artifact else "",
                            "artifact_path": (
                                _relative_artifact_path(run_dir, artifact.path)
                                if artifact else ""
                            ),
                            "artifact_sha256": artifact.sha256 if artifact else "",
                            "error_kind": result.error.kind if result.error else "",
                            "error_message": result.error.message if result.error else "",
                            "provider_metadata": json.dumps(
                                metadata, sort_keys=True, default=str
                            ),
                        })
                    else:
                        failed_base_errors[(model.model_key, prompt.prompt_id, sample_index)] = (
                            f"base model {model.model_key} failed: {execution.error_message or 'execution failed'}"
                        )

                    persist(row)

        return rows
    finally:
        if lock is not None:
            lock.close()

