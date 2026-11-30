from __future__ import annotations

import base64
import csv
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from benchmark_core import ArtifactStore

from imagegen_bench.config import ResolvedImageModel
from imagegen_bench.planning import build_run_plan
from imagegen_bench.providers.kandinsky_imagesr import KandinskyImageSRProvider
from imagegen_bench.runner import execute_run_plan
from imagegen_bench.showcase_imagesr import _prepare_case_images, build_imagesr_showcase_run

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


def test_build_imagesr_showcase_run_writes_four_column_matrix(tmp_path: Path, monkeypatch) -> None:
    plan = build_run_plan(
        ROOT,
        model_keys=["flux-3-image-klein-gguf-q5km"],
        profile_id="pilot",
    )

    class FakeBaseProvider:
        def __init__(self, store: ArtifactStore, model: ResolvedImageModel) -> None:
            self.store = store
            self.model = model

        def generate(self, request):
            from benchmark_core import InferenceResult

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
                latency_ms=2.0,
            )

    source_root = tmp_path / "src_results"
    execute_run_plan(
        plan,
        output_dir=source_root,
        environ={},
        provider_factory=lambda m, s, _e: FakeBaseProvider(s, m),
    )
    [source_run_dir] = [p for p in source_root.iterdir() if p.is_dir()]

    monkeypatch.setattr(
        "imagegen_bench.showcase_imagesr._prepare_case_images",
        lambda _p, *, use_case: (
            TINY_PNG,
            TINY_PNG,
            TINY_PNG,
            (1024, 1024),
            2 if use_case == "sr_x2_from_512" else 1,
            f"desc:{use_case}",
        ),
    )

    seen_calls: list[tuple[int, int]] = []

    def fake_factory(store: ArtifactStore, opts, _env) -> KandinskyImageSRProvider:
        return KandinskyImageSRProvider(
            model_id="kandinskylab/Kandinsky-ImageSR-2.0-GGUF",
            weights_path=tmp_path / "x1.gguf",
            artifact_store=store,
            generation_options=opts,
            pipeline_loader=lambda *_: (
                lambda _img, *, upscale_factor, creativity: (
                    seen_calls.append((upscale_factor, creativity))
                    or SimpleNamespace(images=[FakePilImage()])
                ),
                "mps",
            ),
            image_loader=lambda _path: "rgb",
        )

    out_root = tmp_path / "showcase"
    summary = build_imagesr_showcase_run(
        source_run_dir,
        output_dir=out_root,
        prompt_ids=["text-004", "photo-004"],
        use_cases=["sr_x2_from_512", "restore_jpeg_q15"],
        creativity_levels=(4, 7),
        provider_factory=fake_factory,
    )
    assert summary["rows_written"] == 16  # 2 cases * 2 prompts * 4 arms
    assert summary["valid_sr"] == 8
    assert seen_calls == [(2, 4), (2, 7), (2, 4), (2, 7), (1, 4), (1, 7), (1, 4), (1, 7)]

    run_dir = Path(summary["run_dir"])
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["requested_models"]["model_keys"] == [
        "01-baseline",
        "02-kandinsky-sr-c4",
        "03-kandinsky-sr-c7",
        "04-reference-1k",
    ]
    with (run_dir / "evidence.csv").open("r", encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == 16
    assert {r["category"] for r in rows} == {"sr_x2_from_512", "restore_jpeg_q15"}
    for row in rows:
        assert (run_dir / row["artifact_path"]).is_file()


def test_prepare_case_images_produces_expected_sizes(tmp_path: Path) -> None:
    pil_image = pytest.importorskip("PIL.Image")
    src = tmp_path / "sample.png"
    pil_image.new("RGB", (512, 512), color=(40, 120, 200)).save(src, format="PNG")

    low_png, base_png, ref_png, ref_size, scale, _ = _prepare_case_images(
        src, use_case="sr_x2_from_512"
    )
    assert ref_size == (512, 512)
    assert scale == 2
    assert len(low_png) > 0 and len(base_png) > 0 and len(ref_png) > 0

    for uc, expected_scale in (("sr_x4_from_256", 4), ("restore_jpeg_q15", 1), ("restore_blur", 1)):
        _, _, _, _, actual_scale, _ = _prepare_case_images(src, use_case=uc)
        assert actual_scale == expected_scale
