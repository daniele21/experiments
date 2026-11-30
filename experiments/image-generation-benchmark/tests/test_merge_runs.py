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

ROOT = Path(__file__).parents[1]

TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4"
    "z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg=="
)


class FakePilImage:
    def __init__(self, payload: bytes = TINY_PNG, size: tuple[int, int] = (1024, 1024)) -> None:
        self.payload = payload
        self.size = size

    def convert(self, mode: str) -> FakePilImage:
        del mode
        return self

    def save(self, buffer, *, format: str) -> None:
        del format
        buffer.write(self.payload)


def _fake_provider_factory(tmp_path: Path):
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
                metadata={"korgis": {"seed": request.generation.seed}},
            )

    def _factory(model: ResolvedImageModel, store: ArtifactStore, _environ):
        if model.provider_type == "kandinsky-imagesr":
            return KandinskyImageSRProvider(
                model_id=model.model_id,
                weights_path=tmp_path / "x1.gguf",
                artifact_store=store,
                generation_options=model.generation,
                pipeline_loader=lambda *_: (
                    lambda _img, **_kw: SimpleNamespace(images=[FakePilImage()]),
                    "mps",
                ),
                image_loader=lambda _path: "rgb",
            )
        return FakeBaseProvider(store, model)

    return _factory


def test_merge_benchmark_runs_combines_flux_and_qwen_families(tmp_path: Path) -> None:
    factory = _fake_provider_factory(tmp_path)
    src_a = tmp_path / "run_a"
    src_b = tmp_path / "run_b"

    plan_a = build_run_plan(
        ROOT,
        model_keys=["flux-3-image-klein-gguf-q5km", "flux-3-image-klein-kandinsky-sr-x1"],
        profile_id="pilot",
    )
    plan_b = build_run_plan(
        ROOT,
        model_keys=["qwen-image-2.1-turbo-gguf-q4km", "qwen-image-2.1-turbo-kandinsky-sr-x1"],
        profile_id="pilot",
    )

    execute_run_plan(plan_a, output_dir=src_a, environ={}, provider_factory=factory)
    execute_run_plan(plan_b, output_dir=src_b, environ={}, provider_factory=factory)

    [dir_a] = [p for p in src_a.iterdir() if p.is_dir()]
    [dir_b] = [p for p in src_b.iterdir() if p.is_dir()]

    out_root = tmp_path / "merged"
    summary = merge_benchmark_runs([dir_a, dir_b], output_dir=out_root)
    assert summary["rows_written"] == 16
    assert summary["models"] == [
        "flux-3-image-klein-gguf-q5km",
        "flux-3-image-klein-kandinsky-sr-x1",
        "qwen-image-2.1-turbo-gguf-q4km",
        "qwen-image-2.1-turbo-kandinsky-sr-x1",
    ]

    merged_dir = Path(summary["run_dir"])
    manifest = json.loads((merged_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["requested_models"]["model_keys"] == summary["models"]
    assert manifest["parameters"]["source_run_ids"] == [dir_a.name, dir_b.name]
    assert (
        manifest["parameters"]["benchmark_mapping"]["flux-3-image-klein-kandinsky-sr-x1"]["base_model"]
        == "flux-3-image-klein-gguf-q5km"
    )
    assert (
        manifest["parameters"]["benchmark_mapping"]["qwen-image-2.1-turbo-kandinsky-sr-x1"]["base_model"]
        == "qwen-image-2.1-turbo-gguf-q4km"
    )

    with (merged_dir / "evidence.csv").open("r", encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == 16
    for row in rows:
        assert row["run_id"] == summary["run_id"]
        assert (merged_dir / row["artifact_path"]).is_file()
