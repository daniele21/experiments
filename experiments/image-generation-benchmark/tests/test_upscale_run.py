from __future__ import annotations

import base64
import csv
import json
from pathlib import Path
from types import SimpleNamespace

from benchmark_core import ArtifactStore, InferenceResult

from imagegen_bench.config import ResolvedImageModel
from imagegen_bench.merge_runs import merge_benchmark_runs
from imagegen_bench.planning import build_run_plan
from imagegen_bench.providers.kandinsky_imagesr import KandinskyImageSRProvider
from imagegen_bench.runner import execute_run_plan
from imagegen_bench.upscale_run import build_upscale_comparison_run

ROOT = Path(__file__).parents[1]

TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4"
    "z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg=="
)


class FakePilImage:
    def __init__(self, size: tuple[int, int]) -> None:
        self.size = size

    def convert(self, mode: str) -> FakePilImage:
        del mode
        return self

    def save(self, buffer, *, format: str) -> None:
        del format
        buffer.write(TINY_PNG)


def test_build_upscale_comparison_run_creates_x2_and_x4_arms_for_both_models(
    tmp_path: Path,
) -> None:
    class FakeBaseProvider:
        def __init__(self, store: ArtifactStore, model: ResolvedImageModel) -> None:
            self.store = store
            self.model = model

        def generate(self, request):
            artifact = self.store.persist_bytes(
                artifact_id=f"{request.request_id}-base",
                media_type="image",
                data=TINY_PNG,
                mime_type="image/png",
            )
            return InferenceResult(
                provider_id="korgis-image",
                model_id=self.model.model_id,
                raw_output={},
                output_artifacts=(artifact,),
                latency_ms=10.0,
            )

    src_a = tmp_path / "a"
    src_b = tmp_path / "b"
    plan_a = build_run_plan(ROOT, model_keys=["flux-3-image-klein-gguf-q5km"], profile_id="smoke")
    plan_b = build_run_plan(ROOT, model_keys=["qwen-image-2.1-turbo-gguf-q4km"], profile_id="smoke")
    execute_run_plan(plan_a, output_dir=src_a, environ={}, provider_factory=lambda m, s, _e: FakeBaseProvider(s, m))
    execute_run_plan(plan_b, output_dir=src_b, environ={}, provider_factory=lambda m, s, _e: FakeBaseProvider(s, m))
    [dir_a] = [p for p in src_a.iterdir() if p.is_dir()]
    [dir_b] = [p for p in src_b.iterdir() if p.is_dir()]

    merged_root = tmp_path / "merged"
    merged = merge_benchmark_runs([dir_a, dir_b], output_dir=merged_root)
    merged_dir = Path(merged["run_dir"])

    seen_scales: list[tuple[int, int]] = []

    def fake_refiner_factory(store: ArtifactStore, opts, _env) -> KandinskyImageSRProvider:
        return KandinskyImageSRProvider(
            model_id="kandinskylab/Kandinsky-ImageSR-2.0-GGUF",
            weights_path=tmp_path / "x1.gguf",
            artifact_store=store,
            generation_options=opts,
            pipeline_loader=lambda *_: (
                lambda _img, *, upscale_factor, creativity: (
                    seen_scales.append((upscale_factor, creativity))
                    or SimpleNamespace(images=[FakePilImage((256 * upscale_factor, 256 * upscale_factor))])
                ),
                "mps",
            ),
            image_loader=lambda _path: "rgb",
        )

    out_root = tmp_path / "upscale_out"
    summary = build_upscale_comparison_run(
        merged_dir,
        output_dir=out_root,
        base_size=256,
        scales=(2, 4),
        creativity=5,
        refiner_factory=fake_refiner_factory,
        downsampler=lambda _path, _size: TINY_PNG,
    )

    assert summary["profile"] == "upscale-256-x2-x4"
    assert summary["models"] == [
        "flux-3-image-klein-256",
        "flux-3-image-klein-256+kandinsky-sr-x2",
        "flux-3-image-klein-256+kandinsky-sr-x4",
        "qwen-image-2.1-turbo-256",
        "qwen-image-2.1-turbo-256+kandinsky-sr-x2",
        "qwen-image-2.1-turbo-256+kandinsky-sr-x4",
    ]
    assert summary["rows_written"] == 24  # 4 prompts * 6 arms
    assert summary["valid_sr"] == 16
    assert seen_scales == [(2, 5), (4, 5)] * 8

    out_dir = Path(summary["run_dir"])
    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["parameters"]["profile"] == "upscale-256-x2-x4"
    assert (
        manifest["parameters"]["benchmark_mapping"]["flux-3-image-klein-256+kandinsky-sr-x4"]["base_model"]
        == "flux-3-image-klein-256"
    )
    with (out_dir / "evidence.csv").open("r", encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == 24
    for row in rows:
        assert (out_dir / row["artifact_path"]).is_file()


def test_pilot_512_profile_and_upscale_arms_resolve() -> None:
    plan = build_run_plan(
        ROOT,
        model_keys=[
            "flux-3-image-klein-gguf-q5km",
            "flux-3-image-klein-kandinsky-sr-x2",
            "qwen-image-2.1-turbo-gguf-q4km",
            "qwen-image-2.1-turbo-kandinsky-sr-x4",
        ],
        profile_id="pilot_512",
    )
    assert plan.profile_id == "pilot_512"
    assert plan.models[0].generation["size"] == "512x512"
    assert plan.models[1].generation["upscale_factor"] == 2
    assert plan.models[1].base_model is not None
    assert plan.models[1].base_model.generation["size"] == "512x512"
    assert plan.models[2].generation["size"] == "512x512"
    assert plan.models[3].generation["upscale_factor"] == 4
