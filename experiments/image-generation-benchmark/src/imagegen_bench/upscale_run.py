from __future__ import annotations

import csv
import io
import json
import os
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
Downsampler = Callable[[Path, int], bytes]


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


def _default_downsampler(source_path: Path, size: int) -> bytes:
    from PIL import Image

    with Image.open(source_path) as raw:
        rgb = raw.convert("RGB")
        resized = rgb.resize((size, size), Image.Resampling.BOX)
        buf = io.BytesIO()
        resized.save(buf, format="PNG")
        return buf.getvalue()


def _parse_json_object(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _low_res_model_key(orig_key: str, base_size: int) -> str:
    if orig_key == "flux-3-image-klein-gguf-q5km":
        return f"flux-3-image-klein-{base_size}"
    if orig_key == "qwen-image-2.1-turbo-gguf-q4km":
        return f"qwen-image-2.1-turbo-{base_size}"
    return f"{orig_key}-{base_size}"


def _is_refiner_row(row: Mapping[str, str], meta: Mapping[str, Any]) -> bool:
    key = str(row.get("model_key") or "")
    if "+kandinsky-sr-" in key or "-kandinsky-sr-" in key:
        return True
    imagesr = meta.get("kandinsky_imagesr")
    return isinstance(imagesr, Mapping) and bool(imagesr.get("base_model_key"))


def build_upscale_comparison_run(
    source_run_dir: Path,
    *,
    output_dir: Path,
    base_size: int = 256,
    scales: Sequence[int] = (2, 4),
    creativity: int = 5,
    model_keys: Sequence[str] | None = None,
    prompt_ids: Sequence[str] | None = None,
    device: str = "auto",
    weights_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
    refiner_factory: RefinerFactory = _default_refiner_factory,
    downsampler: Downsampler = _default_downsampler,
) -> dict[str, Any]:
    """Create a multi-model low-res base + Kandinsky x2/x4 upscaling comparison run."""
    if base_size <= 0:
        raise ValueError("base_size must be positive")
    normalized_scales = tuple(int(s) for s in scales)
    if not normalized_scales or any(s not in {1, 2, 4} for s in normalized_scales):
        raise ValueError(f"scales must be drawn from (1, 2, 4), got {scales!r}")

    env = os.environ if environ is None else environ
    manifest = json.loads((source_run_dir / "manifest.json").read_text(encoding="utf-8"))
    with (source_run_dir / "evidence.csv").open("r", encoding="utf-8", newline="") as handle:
        raw_rows = list(csv.DictReader(handle))

    selected_models = set(model_keys) if model_keys else None
    selected_prompts = set(prompt_ids) if prompt_ids else None

    source_entries: list[dict[str, Any]] = []
    seen_pairs: set[tuple[str, str, int]] = set()
    for row in raw_rows:
        if str(row.get("valid")).lower() != "true":
            continue
        meta = _parse_json_object(row.get("provider_metadata"))
        if _is_refiner_row(row, meta):
            continue
        orig_key = str(row.get("model_key") or "").strip()
        pid = str(row.get("prompt_id") or "").strip()
        sample_idx = int(row.get("sample_index") or 0)
        if not orig_key or not pid:
            continue
        if selected_models is not None and orig_key not in selected_models:
            continue
        if selected_prompts is not None and pid not in selected_prompts:
            continue
        rel_path = str(row.get("artifact_path") or "").strip()
        if not rel_path:
            continue
        artifact_path = (source_run_dir / rel_path).resolve()
        if not artifact_path.is_file():
            continue
        pair = (orig_key, pid, sample_idx)
        if pair in seen_pairs:
            continue
        seen_pairs.add(pair)
        source_entries.append({
            "orig_key": orig_key,
            "low_key": _low_res_model_key(orig_key, base_size),
            "orig_row": row,
            "orig_meta": meta,
            "artifact_path": artifact_path,
            "prompt_id": pid,
            "sample_index": sample_idx,
        })

    if not source_entries:
        raise ValueError(f"No valid base rows found in {source_run_dir}")

    low_keys: list[str] = []
    prompt_order: list[str] = []
    for entry in source_entries:
        if entry["low_key"] not in low_keys:
            low_keys.append(entry["low_key"])
        if entry["prompt_id"] not in prompt_order:
            prompt_order.append(entry["prompt_id"])

    all_model_keys: list[str] = []
    for low_key in low_keys:
        all_model_keys.append(low_key)
        for scale in normalized_scales:
            all_model_keys.append(f"{low_key}+kandinsky-sr-x{scale}")

    profile_name = f"upscale-{base_size}-" + "-".join(f"x{s}" for s in normalized_scales)
    suite_id = str(manifest.get("suite") or "imagegen-core-v1")
    first_params = dict(manifest.get("parameters") or {})
    identity = create_run_identity(
        run_group=f"{suite_id}-{profile_name}",
        suite=suite_id,
        runner_location="experiments/image-generation-benchmark",
    )
    run_dir = output_dir / identity.run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    evidence_path = run_dir / "evidence.csv"

    resolved_weights = str(
        weights_path
        or "~/.lmstudio/models/kandinskylab/Kandinsky-ImageSR-2.0-GGUF/Kandinsky-ImageSR-2.0-x1-Q8_0.gguf"
    )
    base_sr_options: dict[str, Any] = {
        "creativity": int(creativity),
        "device": device,
        "output_format": "png",
        "weights_path": resolved_weights,
    }

    orig_mappings = dict(first_params.get("benchmark_mapping") or {})
    model_generation: dict[str, Any] = {}
    benchmark_mapping: dict[str, Any] = {}

    for entry in source_entries:
        low_key = entry["low_key"]
        orig_key = entry["orig_key"]
        if low_key not in model_generation:
            model_generation[low_key] = {
                "size": f"{base_size}x{base_size}",
                "source_model_key": orig_key,
            }
            benchmark_mapping[low_key] = {
                **dict(orig_mappings.get(orig_key) or {}),
                "resolution": f"{base_size}x{base_size}",
                "source_model": orig_key,
            }
            for scale in normalized_scales:
                arm_key = f"{low_key}+kandinsky-sr-x{scale}"
                out_px = base_size * scale
                model_generation[arm_key] = {**base_sr_options, "upscale_factor": scale}
                benchmark_mapping[arm_key] = {
                    "runtime": "kandinsky-image-sr",
                    "quantization": "Q8_0",
                    "upscale_factor": scale,
                    "creativity": int(creativity),
                    "base_model": low_key,
                    "resolution": f"{out_px}x{out_px}",
                }

    write_environment_manifest(
        run_dir / "manifest.json",
        run_group=identity.run_group,
        suite=suite_id,
        runner_location=identity.runner_location,
        requested_models={"model_keys": all_model_keys},
        resolved_models={
            **dict(manifest.get("resolved_models") or {}),
            "kandinsky-imagesr": ["kandinskylab/Kandinsky-ImageSR-2.0-GGUF"],
        },
        parameters={
            "profile": profile_name,
            "seed": first_params.get("seed"),
            "outputs_per_prompt": first_params.get("outputs_per_prompt", 1),
            "prompt_ids": prompt_order,
            "base_size": base_size,
            "scales": list(normalized_scales),
            "source_run_id": manifest.get("run_id") or source_run_dir.name,
            "model_generation": model_generation,
            "benchmark_mapping": benchmark_mapping,
        },
        pricing={},
        packages=("openai", "google-genai"),
    )

    stores = {key: ArtifactStore(run_dir / "artifacts" / key) for key in all_model_keys}
    shared_provider = refiner_factory(
        stores[f"{low_keys[0]}+kandinsky-sr-x{normalized_scales[0]}"],
        {**base_sr_options, "upscale_factor": normalized_scales[0]},
        env,
    )

    rows_written = 0
    valid_sr = 0
    total_sr = 0

    for entry in source_entries:
        orig_row = entry["orig_row"]
        orig_meta = entry["orig_meta"]
        low_key = entry["low_key"]
        orig_key = entry["orig_key"]
        pid = entry["prompt_id"]
        sample_idx = entry["sample_index"]
        category = str(orig_row.get("category") or "")
        prompt_text = str(orig_row.get("prompt") or "")

        low_bytes = downsampler(entry["artifact_path"], base_size)
        base_artifact = stores[low_key].persist_bytes(
            artifact_id=f"{low_key}-{pid}-r{sample_idx}",
            media_type="image",
            data=low_bytes,
            mime_type="image/png",
            width=base_size,
            height=base_size,
            metadata={"source_model_key": orig_key, "base_size": base_size},
        )
        base_rel_path = str(Path(base_artifact.path).resolve().relative_to(run_dir.resolve()))
        base_meta = {
            **orig_meta,
            "image_dimensions": {"width": base_size, "height": base_size},
        }
        base_row: dict[str, Any] = {
            "run_id": identity.run_id,
            "model_key": low_key,
            "model_id": str(orig_row.get("model_id") or orig_key),
            "provider_id": str(orig_row.get("provider_id") or "korgis-image"),
            "prompt_id": pid,
            "category": category,
            "prompt": prompt_text,
            "sample_index": sample_idx,
            "seed_requested": orig_row.get("seed_requested") or None,
            "seed_effective": orig_row.get("seed_effective") or None,
            "valid": True,
            "latency_ms": float(orig_row.get("latency_ms") or 0.0),
            "artifact_id": base_artifact.artifact_id,
            "artifact_path": base_rel_path,
            "artifact_sha256": base_artifact.sha256,
            "error_kind": "",
            "error_message": "",
            "generation_config": json.dumps(model_generation[low_key], sort_keys=True),
            "provider_metadata": json.dumps(base_meta, sort_keys=True, default=str),
        }
        append_csv_records([base_row], evidence_path)
        rows_written += 1

        for scale in normalized_scales:
            total_sr += 1
            arm_key = f"{low_key}+kandinsky-sr-x{scale}"
            shared_provider.artifact_store = stores[arm_key]
            request = InferenceRequest(
                request_id=f"{arm_key}-{pid}-r{sample_idx}",
                content=(
                    ContentPart(
                        kind="image",
                        media=MediaRef(
                            media_id=base_artifact.artifact_id,
                            media_type="image",
                            location=base_artifact.path,
                            mime_type="image/png",
                            sha256=base_artifact.sha256,
                            width=base_size,
                            height=base_size,
                        ),
                    ),
                ),
                generation=GenerationConfig(
                    extra={
                        "provider_options": {
                            "upscale_factor": scale,
                            "creativity": int(creativity),
                            "device": device,
                            "output_format": "png",
                        }
                    }
                ),
                task_metadata={
                    "prompt": prompt_text,
                    "base_model_key": low_key,
                    "source_artifact_id": base_artifact.artifact_id,
                },
            )
            arm = BenchmarkArm(
                model_key=arm_key,
                task_id=category,
                metadata={"prompt_id": pid, "sample_index": sample_idx, "upscale_factor": scale},
            )
            execution = execute_arm(arm, lambda p=shared_provider, r=request: p.generate(r))
            row: dict[str, Any] = {
                "run_id": identity.run_id,
                "model_key": arm_key,
                "model_id": "kandinskylab/Kandinsky-ImageSR-2.0-GGUF",
                "provider_id": "kandinsky-imagesr",
                "prompt_id": pid,
                "category": category,
                "prompt": prompt_text,
                "sample_index": sample_idx,
                "seed_requested": orig_row.get("seed_requested") or None,
                "seed_effective": orig_row.get("seed_effective") or None,
                "valid": False,
                "latency_ms": execution.elapsed_s * 1000,
                "artifact_id": "",
                "artifact_path": "",
                "artifact_sha256": "",
                "error_kind": execution.error_type or "runner",
                "error_message": execution.error_message or "",
                "generation_config": json.dumps(model_generation[arm_key], sort_keys=True),
                "provider_metadata": "{}",
            }
            if execution.succeeded and execution.value is not None:
                result = execution.value
                artifact = result.output_artifacts[0] if result.output_artifacts else None
                rel_path = (
                    str(Path(artifact.path).resolve().relative_to(run_dir.resolve()))
                    if artifact is not None
                    else ""
                )
                if result.valid:
                    valid_sr += 1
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
            append_csv_records([row], evidence_path)
            rows_written += 1

    return {
        "run_id": identity.run_id,
        "run_dir": str(run_dir),
        "profile": profile_name,
        "models": all_model_keys,
        "rows_written": rows_written,
        "total_sr": total_sr,
        "valid_sr": valid_sr,
    }
