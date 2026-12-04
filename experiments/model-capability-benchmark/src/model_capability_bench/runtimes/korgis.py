from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from benchmark_core import (
    InferenceProvider,
    JsonHttpTransport,
    ResolvedModel,
    TransportPolicy,
)

from model_capability_bench.telemetry.resources import ResourceSamplingProvider

ProviderBuilder = Callable[[ResolvedModel, Mapping[str, str]], InferenceProvider]

_KORGIS_RUNTIME_OVERRIDE_KEYS = {
    "backend",
    "ctx_size",
    "max_kv_size",
    "n_gpu_layers",
    "n_threads",
    "n_batch",
    "n_ubatch",
    "offload_kqv",
    "flash_attn",
    "use_mmap",
    "timeout",
    "startup_timeout",
    "max_concurrent_requests",
    "enable_thinking",
    "show_thinking",
}


class KorgisControlClient:
    def __init__(
        self,
        *,
        base_url: str,
        timeout_seconds: float,
    ) -> None:
        self.api_base = base_url.rstrip("/")
        self.root = self.api_base.removesuffix("/v1")
        self.transport = JsonHttpTransport(
            TransportPolicy(max_retries=0, timeout_seconds=timeout_seconds)
        )
        self.resource_transport = JsonHttpTransport(
            TransportPolicy(
                max_retries=0,
                timeout_seconds=min(timeout_seconds, 2.0),
            )
        )

    def health(self) -> dict[str, Any]:
        payload = self.transport.request("GET", f"{self.root}/health").body
        if not isinstance(payload, dict):
            raise TypeError("Korgis health response must be an object")
        return payload

    def identity(self) -> dict[str, Any]:
        payload = self.transport.request("GET", f"{self.api_base}/runtime/identity").body
        if not isinstance(payload, dict):
            raise TypeError("Korgis runtime identity response must be an object")
        return payload

    def resources(self) -> dict[str, Any]:
        payload = self.resource_transport.request(
            "GET",
            f"{self.root}/api/v1/resources",
        ).body
        if not isinstance(payload, dict):
            raise TypeError("Korgis resources response must be an object")
        return payload

    def activate(
        self,
        model_key: str,
        runtime_config: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        payload_body: dict[str, Any] = {"model": model_key}
        if runtime_config:
            payload_body.update(dict(runtime_config))
        payload = self.transport.request(
            "POST",
            f"{self.root}/api/v1/models/activate",
            payload=payload_body,
        ).body
        if not isinstance(payload, dict):
            raise TypeError("Korgis activate response must be an object")
        return payload

    def unload(self, model_key: str) -> dict[str, Any]:
        payload = self.transport.request(
            "DELETE",
            f"{self.root}/api/v1/models/{model_key}",
        ).body
        if not isinstance(payload, dict):
            raise TypeError("Korgis unload response must be an object")
        return payload


class KorgisManagedRuntime:
    def __init__(
        self,
        *,
        environ: Mapping[str, str],
        provider_builder: ProviderBuilder,
        control_factory: Callable[..., KorgisControlClient] = KorgisControlClient,
    ) -> None:
        self.environ = environ
        self.provider_builder = provider_builder
        self.control_factory = control_factory
        self._control_by_runtime: dict[str, KorgisControlClient] = {}
        self._activation_by_model: dict[str, dict[str, Any]] = {}
        self._runtime_config: dict[str, Any] = {}
        self._verified_model_by_key: dict[str, dict[str, Any]] = {}
        self._effective_runtime_config_by_model: dict[str, dict[str, Any]] = {}

    def _control(self, model: ResolvedModel) -> KorgisControlClient:
        runtime_key = model.runtime.runtime_key
        existing = self._control_by_runtime.get(runtime_key)
        if existing is not None:
            return existing

        provider = model.provider
        if provider.base_url_env is None:
            raise ValueError(
                f"Korgis provider {provider.provider_key!r} has no base_url_env"
            )
        base_url = self.environ.get(provider.base_url_env)
        if not base_url:
            raise ValueError(
                f"Korgis provider {provider.provider_key!r} requires "
                f"{provider.base_url_env!r}"
            )

        timeout_env = str(
            model.runtime.options.get("control_timeout_env")
            or "KORGIS_CONTROL_TIMEOUT_SECONDS"
        )
        timeout_seconds = float(self.environ.get(timeout_env, "360"))
        control = self.control_factory(
            base_url=base_url,
            timeout_seconds=timeout_seconds,
        )
        self._control_by_runtime[runtime_key] = control
        return control

    def configure(self, runtime_config: Mapping[str, object]) -> None:
        config = dict(runtime_config)
        unknown = sorted(set(config) - _KORGIS_RUNTIME_OVERRIDE_KEYS)
        if unknown:
            raise ValueError(
                "Unsupported Korgis runtime override keys: " + ", ".join(unknown)
            )
        self._runtime_config = config

    def prepare(self, model: ResolvedModel) -> InferenceProvider:
        control = self._control(model)
        health = control.health()
        if not health.get("ok"):
            raise RuntimeError(
                f"Korgis runtime {model.runtime.runtime_key!r} is not healthy"
            )
        artifact = model.model.artifact
        requirements = artifact.metadata if artifact is not None else {}
        if requirements.get("required_response_cache_disabled") and (
            type(health.get("inference_cache_max_entries")) is not int
            or health["inference_cache_max_entries"] != 0
        ):
            raise RuntimeError("Korgis response cache must be disabled for this benchmark")
        activation = control.activate(
            model.effective_model_id,
            self._runtime_config,
        )
        if activation.get("ok") is False:
            raise RuntimeError(
                f"Korgis failed to activate {model.effective_model_id!r}: "
                f"{activation}"
            )
        effective_health = control.health()
        if not effective_health.get("ok"):
            raise RuntimeError(
                f"Korgis runtime {model.runtime.runtime_key!r} became unhealthy "
                "after activation"
            )
        effective_runtime_config = {
            key: effective_health.get(key)
            for key in _KORGIS_RUNTIME_OVERRIDE_KEYS
            if key in effective_health
        }
        for key, requested in self._runtime_config.items():
            actual = effective_runtime_config.get(key)
            if actual is not None and actual != requested:
                raise RuntimeError(
                    f"Korgis runtime override {key!r} was not applied: "
                    f"requested={requested!r}, actual={actual!r}"
                )
        if requirements.get("required_artifact_digest_kind"):
            try:
                public = self._verify_runtime_identity(control, model, activation)
            except Exception:
                # A failed identity check must not leak a runtime this call loaded.
                # Do not unload a pre-existing runtime owned by another caller.
                if activation.get("loaded") is True:
                    control.unload(model.effective_model_id)
                raise
            self._verified_model_by_key[model.model.model_key] = public["model"]
            effective_runtime_config.update(public["runtime"]["config"])
        self._activation_by_model[model.model.model_key] = dict(activation)
        self._effective_runtime_config_by_model[model.model.model_key] = (
            effective_runtime_config
        )
        provider = self.provider_builder(model, self.environ)
        telemetry_enabled = self.environ.get(
            "MCB_RESOURCE_TELEMETRY",
            "1",
        ).strip().lower() not in {"0", "false", "no", "off"}
        if not telemetry_enabled:
            return provider

        interval_ms = float(
            self.environ.get("MCB_RESOURCE_SAMPLE_INTERVAL_MS", "250")
        )
        if interval_ms <= 0:
            raise ValueError("MCB_RESOURCE_SAMPLE_INTERVAL_MS must be > 0")
        return ResourceSamplingProvider(
            provider,
            fetch=control.resources,
            runtime_aliases=(
                model.effective_model_id,
                model.model.model_id,
                model.model.model_key,
            ),
            interval_seconds=interval_ms / 1000.0,
        )

    def _verify_runtime_identity(
        self, control: KorgisControlClient, model: ResolvedModel,
        activation: Mapping[str, Any],
    ) -> dict[str, Any]:
        artifact = model.model.artifact
        if artifact is None:
            raise RuntimeError("Korgis artifact requirements unavailable")
        requirements = artifact.metadata
        identity = control.identity()
        key = activation.get("key")
        records = identity.get("models")
        public = records.get(key) if isinstance(records, Mapping) and isinstance(key, str) else None
        if not isinstance(public, dict):
            raise TypeError("Korgis verified identity unavailable")
        item, runtime = public.get("model"), public.get("runtime")
        if not isinstance(item, dict) or not isinstance(runtime, dict):
            raise TypeError("Korgis verified identity incomplete")
        digest = item.get("artifact_digest")
        fingerprint = runtime.get("fingerprint")
        snapshot = activation.get("runtime_identity")
        size = item.get("artifact_size_bytes")
        if (
            item.get("verification") != "verified"
            or item.get("artifact_digest_kind") != requirements["required_artifact_digest_kind"]
            or item.get("shard_count") != requirements.get("required_shard_count")
            or (requirements.get("required_artifact_digest") is not None
                and digest != requirements["required_artifact_digest"])
            or not isinstance(digest, str) or re.fullmatch(r"sha256:[0-9a-f]{64}", digest) is None
            or type(size) is not int or size <= 0
            or (artifact.size_bytes is not None and size != artifact.size_bytes)
            or item.get("quantization") != artifact.quantization
            or item.get("id") != model.model.model_id
            or runtime.get("name") != "llama_server"
            or runtime.get("evidence_grade") != "verified"
            or not isinstance(fingerprint, str)
            or re.fullmatch(r"[0-9a-f]{64}", fingerprint) is None
            or not isinstance(snapshot, Mapping) or snapshot.get("fingerprint") != fingerprint
        ):
            raise RuntimeError("Korgis verified bundle identity mismatch")
        version = runtime.get("version")
        match = (re.fullmatch(r"build-[1-9][0-9]*@([0-9a-f]{7,40})", version)
                 if isinstance(version, str) else None)
        if not match or not str(requirements["required_backend_commit"]).startswith(match[1]):
            raise RuntimeError("Korgis required backend revision mismatch")
        cfg = runtime.get("config")
        expected = requirements.get("required_runtime_config", {})
        if not isinstance(cfg, dict) or any(cfg.get(k) != v for k, v in expected.items()):
            raise RuntimeError("Korgis required runtime configuration mismatch")
        return public

    def execution_metadata(self, model: ResolvedModel) -> dict[str, Any]:
        activation = self._activation_by_model.get(model.model.model_key) or {}
        metadata: dict[str, Any] = {"runtime_source": "korgis"}

        runtime_identity = activation.get("runtime_identity")
        if isinstance(runtime_identity, Mapping):
            metadata["runtime_identity"] = dict(runtime_identity)

        cfg = activation.get("cfg")
        if isinstance(cfg, Mapping):
            for key in ("backend", "quantization"):
                value = cfg.get(key)
                if value is not None:
                    metadata[key] = value

        activation_key = activation.get("key")
        if activation_key:
            metadata["runtime_key"] = str(activation_key)
        effective = self._effective_runtime_config_by_model.get(
            model.model.model_key
        )
        if effective:
            metadata["runtime_config"] = dict(effective)
        verified = self._verified_model_by_key.get(model.model.model_key)
        if verified is not None:
            metadata["artifact_size_bytes"] = verified["artifact_size_bytes"]
            metadata["artifact_digest"] = verified["artifact_digest"]
            metadata["artifact_digest_kind"] = verified["artifact_digest_kind"]
            metadata["artifact_shard_count"] = verified["shard_count"]
            return metadata
        model_path = activation.get("cfg", {}).get("model_path")
        if not model_path:
            control = self._control_by_runtime.get(model.runtime.runtime_key)
            if control is not None:
                try:
                    model_path = control.health().get("model_path")
                except Exception:  # noqa: BLE001 - optional evidence only
                    model_path = None
        # Legacy single-file fallback only; a numbered GGUF path is not a size.
        if model_path and not re.search(r"-\d{5}-of-\d{5}\.gguf$", str(model_path), re.IGNORECASE):
            try:
                metadata["artifact_size_bytes"] = Path(str(model_path)).stat().st_size
            except OSError:
                pass
        return metadata

    def release(self, model: ResolvedModel) -> None:
        control = self._control(model)
        unloaded = control.unload(model.effective_model_id)
        if unloaded.get("ok") is False:
            raise RuntimeError(
                f"Korgis failed to unload {model.effective_model_id!r}: {unloaded}"
            )
        self._activation_by_model.pop(model.model.model_key, None)
        self._verified_model_by_key.pop(model.model.model_key, None)
        self._effective_runtime_config_by_model.pop(model.model.model_key, None)
        self._runtime_config = {}
