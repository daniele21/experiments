from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from benchmark_core import ConfigError, TransportPolicy, load_yaml_section


@dataclass(frozen=True)
class ResolvedImageModel:
    model_key: str
    model_id: str
    runtime_key: str
    provider_key: str
    provider_type: str
    api_key_env: str | None
    base_url_env: str | None
    generation: Mapping[str, Any]
    benchmark_mapping: Mapping[str, Any]
    transport_policy: TransportPolicy
    model_path_env: str | None = None
    base_model_key: str | None = None
    base_model: ResolvedImageModel | None = None


def _mapping(value: Any, *, context: str) -> dict[str, Any]:
    if not isinstance(value, Mapping):
        raise ConfigError(f"{context} must be a mapping")
    return {str(key): item for key, item in value.items()}


def _resolve_model(
    model_key: str,
    *,
    models: Mapping[str, Any],
    runtimes: Mapping[str, Any],
    providers: Mapping[str, Any],
    resolving: set[str],
) -> ResolvedImageModel:
    if model_key in resolving:
        raise ConfigError(f"Circular base_model reference involving {model_key!r}")
    if model_key not in models:
        raise ConfigError(f"Unknown image model: {model_key}")

    resolving.add(model_key)
    try:
        model = _mapping(models[model_key], context=f"model {model_key!r}")
        runtime_key = str(model.get("runtime", "")).strip()
        if not runtime_key or runtime_key not in runtimes:
            raise ConfigError(f"{model_key}: unknown runtime {runtime_key!r}")

        runtime = _mapping(runtimes[runtime_key], context=f"runtime {runtime_key!r}")
        provider_key = str(runtime.get("provider", "")).strip()
        if not provider_key or provider_key not in providers:
            raise ConfigError(f"{runtime_key}: unknown provider {provider_key!r}")

        provider = _mapping(providers[provider_key], context=f"provider {provider_key!r}")
        transport = _mapping(
            runtime.get("transport"),
            context=f"runtime {runtime_key!r} transport",
        )
        capabilities = _mapping(
            model.get("capabilities"),
            context=f"model {model_key!r} capabilities",
        )
        if not bool(capabilities.get("image_output")):
            raise ConfigError(f"{model_key}: image_output capability is required")

        raw_api_key_env = provider.get("api_key_env")
        api_key_env = str(raw_api_key_env).strip() if raw_api_key_env else None
        raw_base_url_env = provider.get("base_url_env")
        base_url_env = str(raw_base_url_env).strip() if raw_base_url_env else None
        raw_model_path_env = provider.get("model_path_env")
        model_path_env = str(raw_model_path_env).strip() if raw_model_path_env else None

        raw_base_model = model.get("base_model")
        base_model_key = str(raw_base_model).strip() if raw_base_model else None
        base_model: ResolvedImageModel | None = None
        if base_model_key:
            base_model = _resolve_model(
                base_model_key,
                models=models,
                runtimes=runtimes,
                providers=providers,
                resolving=resolving,
            )
            if base_model.base_model_key is not None:
                raise ConfigError(
                    f"{model_key}: base_model {base_model_key!r} cannot itself have a base_model"
                )

        resolved = ResolvedImageModel(
            model_key=model_key,
            model_id=str(model.get("model_id", "")).strip(),
            runtime_key=runtime_key,
            provider_key=provider_key,
            provider_type=str(provider.get("type", "")).strip(),
            api_key_env=api_key_env,
            base_url_env=base_url_env,
            generation=_mapping(
                model.get("generation"),
                context=f"model {model_key!r} generation",
            ),
            benchmark_mapping=_mapping(
                model.get("benchmark_mapping"),
                context=f"model {model_key!r} benchmark_mapping",
            ),
            transport_policy=TransportPolicy(
                max_retries=int(transport["max_retries"]),
                timeout_seconds=float(transport["timeout_seconds"]),
            ),
            model_path_env=model_path_env,
            base_model_key=base_model_key,
            base_model=base_model,
        )
        if not resolved.model_id:
            raise ConfigError(f"{resolved.model_key}: model_id is required")
        if not resolved.provider_type:
            raise ConfigError(f"{resolved.provider_key}: provider type is required")
        return resolved
    finally:
        resolving.discard(model_key)


def resolve_image_models(
    root: Path,
    model_keys: Sequence[str],
) -> tuple[ResolvedImageModel, ...]:
    models = load_yaml_section(root / "models.yaml", "models", required=True)
    runtimes = load_yaml_section(root / "runtimes.yaml", "runtimes", required=True)
    providers = load_yaml_section(root / "runtimes.yaml", "providers", required=True)

    return tuple(
        _resolve_model(
            model_key,
            models=models,
            runtimes=runtimes,
            providers=providers,
            resolving=set(),
        )
        for model_key in model_keys
    )
