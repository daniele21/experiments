from __future__ import annotations

import csv
import io
import json
import os
import time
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

ShowcaseProviderFactory = Callable[
    [ArtifactStore, Mapping[str, Any], Mapping[str, str]],
    KandinskyImageSRProvider,
]

DEFAULT_USE_CASES: tuple[str, ...] = (
    "sr_x2_from_512",
    "sr_x4_from_256",
    "restore_jpeg_q15",
    "restore_blur",
)

_BASELINE_KEY = "01-baseline"
_KANDINSKY_C4_KEY = "02-kandinsky-sr-c4"
_KANDINSKY_C7_KEY = "03-kandinsky-sr-c7"
_REFERENCE_KEY = "04-reference-1k"


def _default_provider_factory(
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


def _pil_to_png_bytes(image: Any) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def _prepare_case_images(
    source_path: Path,
    *,
    use_case: str,
) -> tuple[bytes, bytes, bytes, tuple[int, int], int, str]:
    """Build (input_for_sr_png, baseline_comparison_png, reference_png, ref_size, scale, desc)."""
    from PIL import Image, ImageFilter

    with Image.open(source_path) as raw:
        ref = raw.convert("RGB")
        ref_size = ref.size
        ref_png = _pil_to_png_bytes(ref)

        if use_case == "sr_x2_from_512":
            low = ref.resize((ref.width // 2, ref.height // 2), Image.Resampling.BICUBIC)
            baseline = low.resize(ref_size, Image.Resampling.BICUBIC)
            return (
                _pil_to_png_bytes(low),
                _pil_to_png_bytes(baseline),
                ref_png,
                ref_size,
                2,
                f"2x Super-Resolution from {low.width}x{low.height} to {ref.width}x{ref.height} vs bicubic resize.",
            )

        if use_case == "sr_x4_from_256":
            low = ref.resize((ref.width // 4, ref.height // 4), Image.Resampling.BICUBIC)
            baseline = low.resize(ref_size, Image.Resampling.BICUBIC)
            return (
                _pil_to_png_bytes(low),
                _pil_to_png_bytes(baseline),
                ref_png,
                ref_size,
                4,
                f"4x Super-Resolution from {low.width}x{low.height} to {ref.width}x{ref.height} vs bicubic resize.",
            )

        if use_case == "restore_jpeg_q15":
            jpg_buf = io.BytesIO()
            ref.save(jpg_buf, format="JPEG", quality=15, subsampling=2)
            jpg_buf.seek(0)
            with Image.open(jpg_buf) as compressed:
                degraded_png = _pil_to_png_bytes(compressed.convert("RGB"))
            return (
                degraded_png,
                degraded_png,
                ref_png,
                ref_size,
                1,
                "1x Artifact Restoration from heavily compressed JPEG (quality=15, 4:2:0).",
            )

        if use_case == "restore_blur":
            blurred = ref.filter(ImageFilter.GaussianBlur(radius=2.0))
            degraded_png = _pil_to_png_bytes(blurred)
            return (
                degraded_png,
                degraded_png,
                ref_png,
                ref_size,
                1,
                "1x Deblur / Detail Recovery from Gaussian-blurred input (radius=2.0).",
            )

    raise ValueError(f"Unsupported ImageSR showcase use case: {use_case!r}")


def _load_source_entries(
    source_run_dir: Path,
    *,
    model_key: str | None,
    prompt_ids: Sequence[str] | None,
) -> list[dict[str, Any]]:
    with (source_run_dir / "evidence.csv").open("r", encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))

    selected_prompts = set(prompt_ids) if prompt_ids else None
    seen: set[str] = set()
    entries: list[dict[str, Any]] = []
    for row in rows:
        if str(row.get("valid")).lower() != "true":
            continue
        if model_key and row.get("model_key") != model_key:
            continue
        pid = str(row.get("prompt_id") or "")
        if not pid or pid in seen:
            continue
        if selected_prompts is not None and pid not in selected_prompts:
            continue
        rel_path = str(row.get("artifact_path") or "")
        if not rel_path:
            continue
        artifact_path = (source_run_dir / rel_path).resolve()
        if not artifact_path.is_file():
            continue
        seen.add(pid)
        entries.append({
            "prompt_id": pid,
            "prompt": str(row.get("prompt") or ""),
            "source_model_key": str(row.get("model_key") or ""),
            "artifact_path": artifact_path,
        })
    return entries


def _static_row(
    *,
    run_id: str,
    run_dir: Path,
    store: ArtifactStore,
    model_key: str,
    model_id: str,
    provider_id: str,
    prompt_id: str,
    category: str,
    prompt_text: str,
    data: bytes,
    size: tuple[int, int],
    generation_config: Mapping[str, Any],
    metadata: Mapping[str, Any],
) -> dict[str, Any]:
    artifact = store.persist_bytes(
        artifact_id=f"{model_key}-{prompt_id}-0",
        media_type="image",
        data=data,
        mime_type="image/png",
        width=size[0],
        height=size[1],
        metadata=dict(metadata),
    )
    rel_path = str(Path(artifact.path).resolve().relative_to(run_dir.resolve()))
    return {
        "run_id": run_id,
        "model_key": model_key,
        "model_id": model_id,
        "provider_id": provider_id,
        "prompt_id": prompt_id,
        "category": category,
        "prompt": prompt_text,
        "sample_index": 0,
        "seed_requested": None,
        "seed_effective": None,
        "valid": True,
        "latency_ms": 0.0,
        "artifact_id": artifact.artifact_id,
        "artifact_path": rel_path,
        "artifact_sha256": artifact.sha256,
        "error_kind": "",
        "error_message": "",
        "generation_config": json.dumps(dict(generation_config), sort_keys=True),
        "provider_metadata": json.dumps(dict(metadata), sort_keys=True),
    }


def build_imagesr_showcase_run(
    source_run_dir: Path,
    *,
    output_dir: Path,
    environ: Mapping[str, str] | None = None,
    source_model_key: str | None = None,
    prompt_ids: Sequence[str] | None = None,
    use_cases: Sequence[str] = DEFAULT_USE_CASES,
    creativity_levels: tuple[int, int] = (4, 7),
    device: str = "auto",
    weights_path: Path | None = None,
    provider_factory: ShowcaseProviderFactory = _default_provider_factory,
) -> dict[str, Any]:
    """Generate a multi-use-case ImageSR comparison run directly inspectable in the UI."""
    env = os.environ if environ is None else environ
    entries = _load_source_entries(
        source_run_dir,
        model_key=source_model_key,
        prompt_ids=prompt_ids,
    )
    if not entries:
        raise ValueError(f"No valid source images found in {source_run_dir}")

    c_low, c_high = int(creativity_levels[0]), int(creativity_levels[1])
    c_low_key = f"02-kandinsky-sr-c{c_low}"
    c_high_key = f"03-kandinsky-sr-c{c_high}"
    model_keys = [_BASELINE_KEY, c_low_key, c_high_key, _REFERENCE_KEY]

    identity = create_run_identity(
        run_group="imagesr-showcase-v1",
        suite="kandinsky-imagesr-showcase",
        runner_location="experiments/image-generation-benchmark",
    )
    run_dir = output_dir / identity.run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    evidence_path = run_dir / "evidence.csv"

    resolved_weights = str(
        weights_path
        or "~/.lmstudio/models/kandinskylab/Kandinsky-ImageSR-2.0-GGUF/Kandinsky-ImageSR-2.0-x1-Q8_0.gguf"
    )
    base_options: dict[str, Any] = {
        "device": device,
        "output_format": "png",
        "weights_path": resolved_weights,
    }

    write_environment_manifest(
        run_dir / "manifest.json",
        run_group=identity.run_group,
        suite="kandinsky-imagesr-showcase",
        runner_location=identity.runner_location,
        requested_models={"model_keys": model_keys},
        resolved_models={
            "baseline": ["degraded-or-bicubic"],
            "kandinsky-imagesr": ["kandinskylab/Kandinsky-ImageSR-2.0-GGUF"],
            "reference": [entries[0]["source_model_key"]],
        },
        parameters={
            "profile": "imagesr-showcase",
            "source_run_dir": str(source_run_dir),
            "use_cases": list(use_cases),
            "creativity_levels": [c_low, c_high],
            "prompt_ids": [f"{uc}:{e['prompt_id']}" for uc in use_cases for e in entries],
            "model_generation": {
                _BASELINE_KEY: {"mode": "bicubic-or-degraded-input"},
                c_low_key: {**base_options, "creativity": c_low},
                c_high_key: {**base_options, "creativity": c_high},
                _REFERENCE_KEY: {"mode": "original-reference"},
            },
            "benchmark_mapping": {
                _BASELINE_KEY: {"runtime": "pil-baseline", "intent": "degraded-or-bicubic"},
                c_low_key: {"runtime": "kandinsky-image-sr", "quantization": "Q8_0", "creativity": c_low},
                c_high_key: {"runtime": "kandinsky-image-sr", "quantization": "Q8_0", "creativity": c_high},
                _REFERENCE_KEY: {"runtime": "source-reference", "base_model": entries[0]["source_model_key"]},
            },
        },
        pricing={},
        packages=("openai", "google-genai"),
    )

    stores = {key: ArtifactStore(run_dir / "artifacts" / key) for key in model_keys}
    inputs_store = ArtifactStore(run_dir / "artifacts" / "_inputs")
    shared_provider = provider_factory(
        stores[c_low_key],
        {**base_options, "upscale_factor": 1, "creativity": c_low},
        env,
    )

    rows_written = 0
    valid_sr = 0
    total_sr = 0

    for use_case in use_cases:
        for entry in entries:
            src_pid = entry["prompt_id"]
            case_prompt_id = f"{use_case}__{src_pid}"
            input_png, baseline_png, ref_png, ref_size, scale, case_desc = _prepare_case_images(
                entry["artifact_path"],
                use_case=use_case,
            )
            prompt_text = f"[{use_case}] {case_desc}\nSource prompt ({src_pid}): {entry['prompt']}"

            input_artifact = inputs_store.persist_bytes(
                artifact_id=f"input-{case_prompt_id}",
                media_type="image",
                data=input_png,
                mime_type="image/png",
            )

            baseline_row = _static_row(
                run_id=identity.run_id,
                run_dir=run_dir,
                store=stores[_BASELINE_KEY],
                model_key=_BASELINE_KEY,
                model_id="bicubic-or-degraded",
                provider_id="showcase-baseline",
                prompt_id=case_prompt_id,
                category=use_case,
                prompt_text=prompt_text,
                data=baseline_png,
                size=ref_size,
                generation_config={"use_case": use_case, "scale": scale},
                metadata={"use_case": use_case, "role": "baseline"},
            )
            ref_row = _static_row(
                run_id=identity.run_id,
                run_dir=run_dir,
                store=stores[_REFERENCE_KEY],
                model_key=_REFERENCE_KEY,
                model_id=entry["source_model_key"],
                provider_id="source-reference",
                prompt_id=case_prompt_id,
                category=use_case,
                prompt_text=prompt_text,
                data=ref_png,
                size=ref_size,
                generation_config={"source_model_key": entry["source_model_key"]},
                metadata={"use_case": use_case, "role": "reference"},
            )
            append_csv_records([baseline_row], evidence_path)
            rows_written += 1

            for arm_key, creativity in ((c_low_key, c_low), (c_high_key, c_high)):
                total_sr += 1
                shared_provider.artifact_store = stores[arm_key]
                request = InferenceRequest(
                    request_id=f"{arm_key}-{case_prompt_id}",
                    content=(
                        ContentPart(
                            kind="image",
                            media=MediaRef(
                                media_id=input_artifact.artifact_id,
                                media_type="image",
                                location=input_artifact.path,
                                mime_type="image/png",
                                sha256=input_artifact.sha256,
                            ),
                        ),
                    ),
                    generation=GenerationConfig(
                        extra={
                            "provider_options": {
                                "upscale_factor": scale,
                                "creativity": creativity,
                                "device": device,
                                "output_format": "png",
                            }
                        }
                    ),
                    task_metadata={
                        "prompt": prompt_text,
                        "base_model_key": entry["source_model_key"],
                        "source_artifact_id": input_artifact.artifact_id,
                    },
                )
                arm = BenchmarkArm(
                    model_key=arm_key,
                    task_id=use_case,
                    metadata={"prompt_id": case_prompt_id, "use_case": use_case},
                )
                started = time.perf_counter()
                execution = execute_arm(arm, lambda p=shared_provider, r=request: p.generate(r))
                elapsed_ms = execution.elapsed_s * 1000 if execution.elapsed_s else (time.perf_counter() - started) * 1000
                row: dict[str, Any] = {
                    "run_id": identity.run_id,
                    "model_key": arm_key,
                    "model_id": "kandinskylab/Kandinsky-ImageSR-2.0-GGUF",
                    "provider_id": "kandinsky-imagesr",
                    "prompt_id": case_prompt_id,
                    "category": use_case,
                    "prompt": prompt_text,
                    "sample_index": 0,
                    "seed_requested": None,
                    "seed_effective": None,
                    "valid": False,
                    "latency_ms": elapsed_ms,
                    "artifact_id": "",
                    "artifact_path": "",
                    "artifact_sha256": "",
                    "error_kind": execution.error_type or "runner",
                    "error_message": execution.error_message or "",
                    "generation_config": json.dumps(
                        {**base_options, "upscale_factor": scale, "creativity": creativity},
                        sort_keys=True,
                    ),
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

            append_csv_records([ref_row], evidence_path)
            rows_written += 1

    return {
        "run_id": identity.run_id,
        "run_dir": str(run_dir),
        "rows_written": rows_written,
        "total_sr": total_sr,
        "valid_sr": valid_sr,
    }
