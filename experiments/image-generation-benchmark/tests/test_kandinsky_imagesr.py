from __future__ import annotations

import base64
import csv
import json
from pathlib import Path
from types import SimpleNamespace

from benchmark_core import (
    ArtifactStore,
    ConfigError,
    ContentPart,
    InferenceRequest,
    InferenceResult,
    MediaRef,
)

from imagegen_bench.config import ResolvedImageModel
from imagegen_bench.planning import build_run_plan
from imagegen_bench.provider_factory import create_image_provider
from imagegen_bench.providers.kandinsky_imagesr import (
    KandinskyImageSRProvider,
    configure_non_cuda_autocast,
    resolve_kandinsky_device,
    resolve_kandinsky_imagesr_weights,
)
from imagegen_bench.refine import refine_existing_run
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
        self.saved_formats: list[str] = []

    def convert(self, mode: str) -> FakePilImage:
        del mode
        return self

    def save(self, buffer, *, format: str) -> None:
        self.saved_formats.append(format)
        buffer.write(self.payload)


def test_resolve_kandinsky_device_selection() -> None:
    torch_mps = SimpleNamespace(
        backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: True)),
        cuda=SimpleNamespace(is_available=lambda: False),
    )
    assert resolve_kandinsky_device("auto", torch_mps) == "mps"
    assert resolve_kandinsky_device("cpu", torch_mps) == "cpu"

    torch_cpu = SimpleNamespace(
        backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: False)),
        cuda=SimpleNamespace(is_available=lambda: False),
    )
    assert resolve_kandinsky_device("auto", torch_cpu) == "cpu"


def test_resolve_kandinsky_weights_prefers_env(tmp_path: Path) -> None:
    env_path = tmp_path / "env.gguf"
    cfg_path = tmp_path / "cfg.gguf"
    assert (
        resolve_kandinsky_imagesr_weights(
            generation_options={"weights_path": str(cfg_path)},
            environ={"KANDINSKY_IMAGESR_GGUF_PATH": str(env_path)},
            model_path_env="KANDINSKY_IMAGESR_GGUF_PATH",
        )
        == env_path
    )
    assert (
        resolve_kandinsky_imagesr_weights(
            generation_options={"weights_path": str(cfg_path)},
            environ={},
            model_path_env="KANDINSKY_IMAGESR_GGUF_PATH",
        )
        == cfg_path
    )


def test_plan_resolves_kandinsky_imagesr_composite_arms() -> None:
    plan = build_run_plan(
        ROOT,
        model_keys=[
            "flux-3-image-klein-gguf-q5km",
            "flux-3-image-klein-kandinsky-sr-x1",
        ],
        profile_id="smoke",
    )
    assert [m.model_key for m in plan.models] == [
        "flux-3-image-klein-gguf-q5km",
        "flux-3-image-klein-kandinsky-sr-x1",
    ]
    sr = plan.models[1]
    assert sr.runtime_key == "kandinsky-imagesr-local"
    assert sr.provider_type == "kandinsky-imagesr"
    assert sr.model_path_env == "KANDINSKY_IMAGESR_GGUF_PATH"
    assert sr.base_model_key == "flux-3-image-klein-gguf-q5km"
    assert sr.base_model is not None
    assert sr.base_model.model_key == "flux-3-image-klein-gguf-q5km"
    assert sr.generation["upscale_factor"] == 1
    assert sr.generation["creativity"] == 4


def test_provider_factory_builds_kandinsky_imagesr_provider(tmp_path: Path) -> None:
    plan = build_run_plan(
        ROOT,
        model_keys=["qwen-image-2.1-turbo-kandinsky-sr-x1"],
        profile_id="smoke",
    )
    gguf_file = tmp_path / "Kandinsky-ImageSR-2.0-x1-Q8_0.gguf"
    gguf_file.write_bytes(b"GGUF")
    provider = create_image_provider(
        plan.models[0],
        artifact_store=ArtifactStore(tmp_path / "artifacts"),
        environ={"KANDINSKY_IMAGESR_GGUF_PATH": str(gguf_file)},
    )
    assert isinstance(provider, KandinskyImageSRProvider)
    assert provider.weights_path == gguf_file


def test_kandinsky_provider_caches_pipeline_and_records_provenance(tmp_path: Path) -> None:
    source_file = tmp_path / "source.png"
    source_file.write_bytes(TINY_PNG)
    weights_file = tmp_path / "model.gguf"
    weights_file.write_bytes(b"GGUF")

    load_calls: list[tuple[str, Path, str]] = []
    pipeline_calls: list[tuple[int, int]] = []

    def fake_loader(model_id: str, weights_path: Path, device: str):
        load_calls.append((model_id, weights_path, device))

        def _run(image, *, upscale_factor: int, creativity: int):
            assert image == "loaded-rgb"
            pipeline_calls.append((upscale_factor, creativity))
            return SimpleNamespace(images=[FakePilImage()])

        return _run, "mps"

    provider = KandinskyImageSRProvider(
        model_id="kandinskylab/Kandinsky-ImageSR-2.0-GGUF",
        weights_path=weights_file,
        artifact_store=ArtifactStore(tmp_path / "store"),
        generation_options={"upscale_factor": 1, "creativity": 5, "device": "auto"},
        pipeline_loader=fake_loader,
        image_loader=lambda _path: "loaded-rgb",
    )

    media_ref = MediaRef(
        media_id="base-0",
        media_type="image",
        location=str(source_file),
        mime_type="image/png",
        sha256="0" * 64,
    )
    for idx in range(2):
        res = provider.generate(
            InferenceRequest(
                request_id=f"req-{idx}",
                content=(ContentPart(kind="image", media=media_ref),),
                task_metadata={"base_model_key": "flux-3-image-klein-gguf-q5km"},
            )
        )
        assert res.valid
        assert res.provider_id == "kandinsky-imagesr"
        assert res.output_artifacts[0].width == 1024
        assert res.metadata["kandinsky_imagesr"]["device"] == "mps"
        assert res.metadata["kandinsky_imagesr"]["creativity"] == 5

    assert len(load_calls) == 1
    assert pipeline_calls == [(1, 5), (1, 5)]


def test_kandinsky_provider_returns_invalid_on_missing_image(tmp_path: Path) -> None:
    provider = KandinskyImageSRProvider(
        model_id="kandinskylab/Kandinsky-ImageSR-2.0-GGUF",
        weights_path=tmp_path / "missing.gguf",
        artifact_store=ArtifactStore(tmp_path / "store"),
        generation_options={"upscale_factor": 1, "creativity": 4},
        pipeline_loader=lambda *_: (lambda *_a, **_k: None, "cpu"),
        image_loader=lambda path: path,
    )
    res = provider.generate(
        InferenceRequest(
            request_id="bad-req",
            input="only text no image",
        )
    )
    assert not res.valid
    assert res.error is not None
    assert "input image" in res.error.message


def test_runner_reuses_base_artifacts_even_if_refiner_listed_first(tmp_path: Path) -> None:
    plan = build_run_plan(
        ROOT,
        model_keys=[
            "flux-3-image-klein-kandinsky-sr-x1",
            "flux-3-image-klein-gguf-q5km",
        ],
        profile_id="smoke",
    )

    base_calls: list[str] = []
    sr_inputs: list[str] = []

    class FakeBaseProvider:
        def __init__(self, store: ArtifactStore, model: ResolvedImageModel) -> None:
            self.store = store
            self.model = model

        def generate(self, request: InferenceRequest) -> InferenceResult:
            base_calls.append(request.request_id)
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
                latency_ms=5.0,
                metadata={"korgis": {"seed": request.generation.seed}},
            )

    def factory(model: ResolvedImageModel, store: ArtifactStore, environ):
        del environ
        if model.provider_type == "kandinsky-imagesr":
            return KandinskyImageSRProvider(
                model_id=model.model_id,
                weights_path=tmp_path / "x1.gguf",
                artifact_store=store,
                generation_options=model.generation,
                pipeline_loader=lambda *_: (
                    lambda img, **_kw: SimpleNamespace(images=[FakePilImage()]),
                    "mps",
                ),
                image_loader=lambda path: sr_inputs.append(str(path)) or "rgb",
            )
        return FakeBaseProvider(store, model)

    rows = execute_run_plan(plan, output_dir=tmp_path, environ={}, provider_factory=factory)
    assert len(rows) == 8
    assert all(row["valid"] for row in rows)
    # Base model ran once per prompt (4 times), NOT twice!
    assert len(base_calls) == 4
    assert len(sr_inputs) == 4
    assert all("flux-3-image-klein-gguf-q5km" in path for path in sr_inputs)


def test_runner_lazily_runs_base_when_only_refiner_requested(tmp_path: Path) -> None:
    plan = build_run_plan(
        ROOT,
        model_keys=["qwen-image-2.1-turbo-kandinsky-sr-x1"],
        profile_id="smoke",
    )

    base_calls: list[int | None] = []

    class FakeBaseProvider:
        def __init__(self, store: ArtifactStore, model: ResolvedImageModel) -> None:
            self.store = store
            self.model = model

        def generate(self, request: InferenceRequest) -> InferenceResult:
            base_calls.append(request.generation.seed)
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
                latency_ms=4.0,
            )

    def factory(model: ResolvedImageModel, store: ArtifactStore, environ):
        del environ
        if model.provider_type == "kandinsky-imagesr":
            return KandinskyImageSRProvider(
                model_id=model.model_id,
                weights_path=tmp_path / "x1.gguf",
                artifact_store=store,
                generation_options=model.generation,
                pipeline_loader=lambda *_: (
                    lambda img, **_kw: SimpleNamespace(images=[FakePilImage()]),
                    "cpu",
                ),
                image_loader=lambda _path: "rgb",
            )
        return FakeBaseProvider(store, model)

    rows = execute_run_plan(plan, output_dir=tmp_path, environ={}, provider_factory=factory)
    assert len(rows) == 4
    assert all(row["valid"] for row in rows)
    assert base_calls == [42, 42, 42, 42]


def test_refine_existing_run_creates_side_by_side_comparison(tmp_path: Path) -> None:
    plan = build_run_plan(
        ROOT,
        model_keys=["flux-3-image-klein-gguf-q5km"],
        profile_id="smoke",
    )

    class FakeBaseProvider:
        def __init__(self, store: ArtifactStore, model: ResolvedImageModel) -> None:
            self.store = store
            self.model = model

        def generate(self, request: InferenceRequest) -> InferenceResult:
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
                latency_ms=3.0,
            )

    source_root = tmp_path / "src_results"
    execute_run_plan(
        plan,
        output_dir=source_root,
        environ={},
        provider_factory=lambda m, s, _e: FakeBaseProvider(s, m),
    )
    [source_run_dir] = [p for p in source_root.iterdir() if p.is_dir()]

    out_root = tmp_path / "refined_results"
    summary = refine_existing_run(
        source_run_dir,
        output_dir=out_root,
        creativity=6,
        refiner_factory=lambda store, opts, _env: KandinskyImageSRProvider(
            model_id="kandinskylab/Kandinsky-ImageSR-2.0-GGUF",
            weights_path=tmp_path / "x1.gguf",
            artifact_store=store,
            generation_options=opts,
            pipeline_loader=lambda *_: (
                lambda img, **_kw: SimpleNamespace(images=[FakePilImage()]),
                "mps",
            ),
            image_loader=lambda _path: "rgb",
        ),
    )
    assert summary["base_rows"] == 4
    assert summary["refined_rows"] == 4
    assert summary["valid_refined"] == 4

    new_run_dir = Path(summary["run_dir"])
    manifest = json.loads((new_run_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["requested_models"]["model_keys"] == [
        "flux-3-image-klein-gguf-q5km",
        "flux-3-image-klein-gguf-q5km+kandinsky-sr-x1",
    ]
    with (new_run_dir / "evidence.csv").open("r", encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == 8
    for row in rows:
        assert (new_run_dir / row["artifact_path"]).is_file()


def test_config_rejects_nested_or_missing_weights(tmp_path: Path) -> None:
    try:
        resolve_kandinsky_imagesr_weights(generation_options={}, environ={})
    except ConfigError:
        pass
    else:
        raise AssertionError("Expected ConfigError when weights_path is missing")


def test_configure_non_cuda_autocast_enables_mps_bf16() -> None:
    autocast_calls: list[tuple[str, str]] = []

    class FakeConfig:
        baked_visual_modulation = True

    class FakeTransformer:
        def __init__(self) -> None:
            self.config = FakeConfig()
            self.observed_during_forward: list[bool] = []

        def register_to_config(self, **kwargs) -> None:
            for key, value in kwargs.items():
                setattr(self.config, key, value)

        def forward(self, hidden_states):
            self.observed_during_forward.append(self.config.baked_visual_modulation)
            return hidden_states

    class FakePipeline:
        def __init__(self) -> None:
            self.transformer = FakeTransformer()

        def _autocast(self, device, dtype):
            raise AssertionError("should be replaced")

    fake_torch = SimpleNamespace(
        bfloat16="bf16",
        float16="fp16",
        autocast=lambda *, device_type, dtype: autocast_calls.append((device_type, dtype))
        or "ctx",
        is_autocast_enabled=lambda dev_type: dev_type == "mps",
    )
    pipe = FakePipeline()
    configure_non_cuda_autocast(pipe, "mps", fake_torch)
    assert pipe._autocast(SimpleNamespace(type="mps"), "bf16") == "ctx"
    assert autocast_calls == [("mps", "bf16")]

    fake_hidden = SimpleNamespace(device=SimpleNamespace(type="mps"), dtype="bf16", shape=(1, 1, 128, 128))
    assert pipe.transformer.forward(fake_hidden) is fake_hidden
    assert pipe.transformer.observed_during_forward == [False]
    assert pipe.transformer.config.baked_visual_modulation is True
