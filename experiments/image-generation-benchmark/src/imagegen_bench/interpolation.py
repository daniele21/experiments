"""Local-only provider adapter for the efficiency experiment."""
from __future__ import annotations

import hashlib
import io
import time
from pathlib import Path
from typing import Any

from benchmark_core import InferenceResult

from imagegen_bench.provider_factory import create_image_provider
from imagegen_bench.providers.common import invalid_result


class LanczosProvider:
    def __init__(self, model: Any, store: Any) -> None:
        self.model = model
        self.store = store

    def generate(self, request: Any) -> InferenceResult:
        from PIL import Image

        started = time.perf_counter()
        try:
            media = next(p.media for p in request.content if p.kind == "image" and p.media)
            data = Path(media.location).read_bytes()
            if hashlib.sha256(data).hexdigest() != media.sha256:
                raise ValueError("source artifact hash mismatch")
            factor = int(self.model.generation["upscale_factor"])
            with Image.open(io.BytesIO(data)) as image:
                size = (image.width * factor, image.height * factor)
                result = image.convert("RGB").resize(size, Image.Resampling.LANCZOS)
                output = io.BytesIO()
                result.save(output, format="PNG")
            artifact = self.store.persist_bytes(
                artifact_id=f"{request.request_id}-lanczos",
                media_type="image", data=output.getvalue(), mime_type="image/png",
                width=size[0], height=size[1],
                metadata={"source_sha256": media.sha256},
            )
            return InferenceResult(
                provider_id="pillow-lanczos", model_id="pillow-lanczos",
                raw_output=None, normalized_output={"artifact_id": artifact.artifact_id},
                output_artifacts=(artifact,), latency_ms=(time.perf_counter()-started)*1000,
                metadata={
                    "image_dimensions": {"width": size[0], "height": size[1]},
                    "interpolation": {
                        "method": "lanczos", "source_sha256": media.sha256,
                        "source_artifact_id": media.media_id, "upscale_factor": factor,
                    },
                },
            )
        except Exception as exc:  # noqa: BLE001 - provider boundary records failures
            return invalid_result(
                provider_id="pillow-lanczos", model_id="pillow-lanczos",
                latency_ms=(time.perf_counter()-started)*1000, exc=exc,
            )


class VerifiedProvider:
    """Reject wrong-size artifacts before the runner caches them as valid inputs."""

    def __init__(self, model: Any, provider: Any) -> None:
        self.model = model
        self.provider = provider

    def generate(self, request: Any) -> InferenceResult:
        from PIL import Image

        started = time.perf_counter()
        try:
            if self.model.base_model_key:
                media = next(p.media for p in request.content if p.kind == "image" and p.media)
                data = Path(media.location).read_bytes()
                if hashlib.sha256(data).hexdigest() != media.sha256:
                    raise ValueError("source hash mismatch")
                expected = int(self.model.benchmark_mapping["native_size"])
                with Image.open(io.BytesIO(data)) as source:
                    if source.size != (expected, expected):
                        raise ValueError(f"source size {source.size} != {expected}x{expected}")
            result = self.provider.generate(request)
            if not result.valid:
                return result
            if len(result.output_artifacts) != 1:
                raise ValueError("expected exactly one image artifact")
            artifact = result.output_artifacts[0]
            data = Path(artifact.path).read_bytes()
            if hashlib.sha256(data).hexdigest() != artifact.sha256:
                raise ValueError("output hash mismatch")
            target = int(self.model.benchmark_mapping["target_size"])
            with Image.open(io.BytesIO(data)) as image:
                image.load()
                if image.size != (target, target):
                    raise ValueError(f"decoded size {image.size} != {target}x{target}")
            return result
        except Exception as exc:  # noqa: BLE001 - provider boundary records failures
            return invalid_result(
                provider_id=self.model.provider_key, model_id=self.model.model_id,
                latency_ms=(time.perf_counter()-started)*1000, exc=exc,
            )


def efficiency_provider_factory(model: Any, store: Any, environ: Any) -> VerifiedProvider:
    if model.provider_type == "pillow-lanczos":
        provider = LanczosProvider(model, store)
    elif model.provider_type in ("korgis-image", "kandinsky-imagesr"):
        provider = create_image_provider(model, artifact_store=store, environ=environ)
    else:
        raise ValueError("only local efficiency providers are permitted")
    return VerifiedProvider(model, provider)
