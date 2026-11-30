from __future__ import annotations

import io
import time
import types
from collections.abc import Callable, Mapping
from contextlib import nullcontext
from pathlib import Path
from typing import Any

from benchmark_core import ArtifactStore, ConfigError, InferenceRequest, InferenceResult

from imagegen_bench.providers.common import invalid_result, mime_type_for_output_format

PipelineLoader = Callable[[str, Path, str], tuple[Any, str]]
ImageLoader = Callable[[Path], Any]

_IMAGESR_INSTALL_HINT = (
    "Kandinsky ImageSR requires optional runtime dependencies. Install with: "
    "uv pip install torch diffusers accelerate transformers huggingface-hub gguf pillow "
    "&& uv pip install --no-deps "
    "'https://huggingface.co/kandinskylab/Kandinsky-ImageSR-2.0-GGUF/resolve/main/python/kandinsky_image_sr-1.1.1-py3-none-any.whl'"
)


def resolve_kandinsky_device(requested: str, torch_module: Any) -> str:
    """Resolve 'auto' to the fastest available PyTorch device."""
    normalized = requested.strip().lower() or "auto"
    if normalized != "auto":
        return normalized
    mps = getattr(getattr(torch_module, "backends", None), "mps", None)
    if mps is not None and mps.is_available():
        return "mps"
    cuda = getattr(torch_module, "cuda", None)
    if cuda is not None and cuda.is_available():
        return "cuda"
    return "cpu"


def resolve_kandinsky_imagesr_weights(
    *,
    generation_options: Mapping[str, Any],
    environ: Mapping[str, str],
    model_path_env: str | None = None,
) -> Path:
    """Resolve the local Kandinsky-ImageSR GGUF path from env or model config."""
    env_value = environ.get(model_path_env, "").strip() if model_path_env else ""
    raw_path = env_value or str(generation_options.get("weights_path") or "").strip()
    if not raw_path:
        env_hint = model_path_env or "KANDINSKY_IMAGESR_GGUF_PATH"
        raise ConfigError(
            f"Missing Kandinsky ImageSR GGUF path; set {env_hint} or generation.weights_path"
        )
    return Path(raw_path).expanduser()


def configure_non_cuda_autocast(
    pipeline: Any,
    resolved_device: str,
    torch_module: Any,
) -> None:
    """Adapt upstream CUDA-only BF16 autocast checks for MPS/CPU inference."""
    if resolved_device == "cuda":
        return

    bfloat16 = torch_module.bfloat16
    float16 = torch_module.float16

    def _device_autocast(self: Any, device: Any, dtype: Any) -> Any:
        del self
        if device.type in ("cuda", "mps", "cpu") and dtype in (float16, bfloat16):
            return torch_module.autocast(device_type=device.type, dtype=dtype)
        return nullcontext()

    pipeline._autocast = types.MethodType(_device_autocast, pipeline)

    transformer = getattr(pipeline, "transformer", None)
    config = getattr(transformer, "config", None)
    if transformer is None or not getattr(config, "baked_visual_modulation", False):
        return

    orig_forward = transformer.forward

    def _mps_or_cpu_forward(*args: Any, **kwargs: Any) -> Any:
        hidden_states = kwargs.get("hidden_states", args[0] if args else None)
        if hidden_states is not None:
            dev_type = hidden_states.device.type
            if (
                hidden_states.dtype != bfloat16
                or not torch_module.is_autocast_enabled(dev_type)
            ):
                raise ValueError(
                    f"The baked modulation bundle requires BF16 autocast on {dev_type}"
                )
            if hidden_states.shape[0] != 1:
                raise ValueError(
                    "The baked modulation bundle requires one tile per transformer call"
                )
        transformer.register_to_config(baked_visual_modulation=False)
        try:
            return orig_forward(*args, **kwargs)
        finally:
            transformer.register_to_config(baked_visual_modulation=True)

    transformer.forward = _mps_or_cpu_forward


def default_kandinsky_pipeline_loader(
    model_id: str,
    weights_path: Path,
    device: str,
) -> tuple[Any, str]:
    """Load Kandinsky ImageSR 2.0 GGUF pipeline on demand."""
    try:
        import torch
        from kandinsky_image_sr.quantization import load_quantized_pipeline
    except ImportError as exc:
        raise RuntimeError(_IMAGESR_INSTALL_HINT) from exc

    if not weights_path.is_file():
        raise FileNotFoundError(f"Kandinsky ImageSR GGUF file not found: {weights_path}")

    resolved_device = resolve_kandinsky_device(device, torch)
    pipeline = load_quantized_pipeline(model_id, weights_path, resolved_device)
    configure_non_cuda_autocast(pipeline, resolved_device, torch)
    return pipeline, resolved_device


def default_image_loader(path: Path) -> Any:
    """Load an RGB image via Pillow on demand."""
    try:
        from PIL import Image
    except ImportError as exc:
        raise RuntimeError(_IMAGESR_INSTALL_HINT) from exc

    with Image.open(path) as source:
        return source.convert("RGB")


def _extract_input_image_path(request: InferenceRequest) -> Path:
    for part in request.content:
        if part.kind == "image" and part.media is not None:
            return Path(part.media.location)
    if isinstance(request.input, (str, Path)):
        candidate = Path(str(request.input)).expanduser()
        if candidate.is_file():
            return candidate
    raise ValueError("Kandinsky ImageSR request requires an input image ContentPart")


def _encode_output_image(
    image: Any,
    output_format: str,
) -> tuple[bytes, int | None, int | None]:
    if isinstance(image, (bytes, bytearray)):
        return bytes(image), None, None

    normalized = output_format.strip().lower()
    pil_format = {
        "png": "PNG",
        "jpeg": "JPEG",
        "jpg": "JPEG",
        "webp": "WEBP",
    }.get(normalized)
    if pil_format is None:
        raise ValueError(f"unsupported image output format: {output_format}")

    buffer = io.BytesIO()
    save_target = image.convert("RGB") if pil_format == "JPEG" else image
    save_target.save(buffer, format=pil_format)
    size = getattr(image, "size", None)
    if isinstance(size, tuple) and len(size) == 2:
        width, height = int(size[0]), int(size[1])
    else:
        width, height = None, None
    return buffer.getvalue(), width, height


class KandinskyImageSRProvider:
    """Local prompt-free super-resolution / x1 enhancement provider using GGUF."""

    provider_id = "kandinsky-imagesr"

    def __init__(
        self,
        *,
        model_id: str,
        weights_path: Path,
        artifact_store: ArtifactStore,
        generation_options: Mapping[str, Any],
        pipeline_loader: PipelineLoader | None = None,
        image_loader: ImageLoader | None = None,
    ) -> None:
        if not model_id.strip():
            raise ValueError("model_id must not be empty")
        self.model_id = model_id
        self.weights_path = weights_path
        self.artifact_store = artifact_store
        self.generation_options = dict(generation_options)
        self._pipeline_loader = pipeline_loader or default_kandinsky_pipeline_loader
        self._image_loader = image_loader or default_image_loader
        self._pipeline: Any = None
        self._resolved_device: str | None = None

    def _get_pipeline(self, requested_device: str) -> tuple[Any, str]:
        if self._pipeline is None:
            self._pipeline, self._resolved_device = self._pipeline_loader(
                self.model_id,
                self.weights_path,
                requested_device,
            )
        return self._pipeline, self._resolved_device or requested_device

    def generate(self, request: InferenceRequest) -> InferenceResult:
        started = time.perf_counter()
        try:
            options = dict(self.generation_options)
            overrides = request.generation.extra.get("provider_options", {})
            if overrides:
                if not isinstance(overrides, Mapping):
                    raise ValueError("provider_options must be a mapping")
                options.update(overrides)

            upscale_factor = int(options.get("upscale_factor", 1))
            creativity = int(options.get("creativity", 4))
            requested_device = str(options.get("device") or "auto")
            output_format = str(options.get("output_format") or "png")
            mime_type = mime_type_for_output_format(output_format)

            input_path = _extract_input_image_path(request)
            if not input_path.is_file():
                raise FileNotFoundError(f"Source image not found: {input_path}")

            pipeline, resolved_device = self._get_pipeline(requested_device)
            source_image = self._image_loader(input_path)
            result = pipeline(
                source_image,
                upscale_factor=upscale_factor,
                creativity=creativity,
            )

            images = getattr(result, "images", None)
            if not images:
                raise ValueError("Kandinsky ImageSR pipeline returned no images")
            image_bytes, width, height = _encode_output_image(images[0], output_format)

            source_meta: dict[str, Any] = {
                "source_image_path": str(input_path),
            }
            for key in ("base_model_key", "source_artifact_id", "prompt"):
                if key in request.task_metadata:
                    source_meta[key] = request.task_metadata[key]

            artifact = self.artifact_store.persist_bytes(
                artifact_id=f"{request.request_id}-{self.provider_id}-0",
                media_type="image",
                data=image_bytes,
                mime_type=mime_type,
                width=width,
                height=height,
                metadata={
                    "provider_id": self.provider_id,
                    "model_id": self.model_id,
                    "request_id": request.request_id,
                    "upscale_factor": upscale_factor,
                    "creativity": creativity,
                },
            )
            effective_options = {
                "upscale_factor": upscale_factor,
                "creativity": creativity,
                "device": resolved_device,
                "output_format": output_format,
                "weights_path": str(self.weights_path),
            }
            return InferenceResult(
                provider_id=self.provider_id,
                model_id=self.model_id,
                raw_output={
                    "upscale_factor": upscale_factor,
                    "creativity": creativity,
                    "device": resolved_device,
                },
                normalized_output={"artifact_id": artifact.artifact_id},
                output_artifacts=(artifact,),
                latency_ms=(time.perf_counter() - started) * 1000,
                metadata={
                    "generation_options": effective_options,
                    "kandinsky_imagesr": {
                        "model_id": self.model_id,
                        "weights_filename": self.weights_path.name,
                        "weights_path": str(self.weights_path),
                        "quantization": "Q8_0",
                        "device": resolved_device,
                        "upscale_factor": upscale_factor,
                        "creativity": creativity,
                        **(
                            {"output_width": width, "output_height": height}
                            if width is not None and height is not None
                            else {}
                        ),
                        **source_meta,
                    },
                },
            )
        except Exception as exc:  # noqa: BLE001 - provider boundary captures failures
            return invalid_result(
                provider_id=self.provider_id,
                model_id=self.model_id,
                latency_ms=(time.perf_counter() - started) * 1000,
                exc=exc,
                metadata={"generation_options": dict(self.generation_options)},
            )
