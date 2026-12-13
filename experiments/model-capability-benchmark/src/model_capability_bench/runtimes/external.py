from __future__ import annotations

from collections.abc import Callable, Mapping

from benchmark_core import InferenceProvider, ResolvedModel

from model_capability_bench.runtimes.native_identity import (
    native_execution_metadata,
    native_resource_fetcher,
)
from model_capability_bench.telemetry.resources import ResourceSamplingProvider

ProviderBuilder = Callable[[ResolvedModel, Mapping[str, str]], InferenceProvider]


class ExternalProviderRuntime:
    def __init__(
        self,
        *,
        environ: Mapping[str, str],
        provider_builder: ProviderBuilder,
    ) -> None:
        self.environ = environ
        self.provider_builder = provider_builder
        self._active_providers: list[InferenceProvider] = []
        self._native_metadata: dict[str, dict] = {}

    def prepare(self, model: ResolvedModel) -> InferenceProvider:
        if model.model.metadata.get("native_profile") is not None:
            self._native_metadata[model.model.model_key] = native_execution_metadata(model, self.environ)
        provider = self.provider_builder(model, self.environ)
        self._active_providers.append(provider)
        if model.model.metadata.get("native_profile") is not None:
            enabled = self.environ.get("MCB_RESOURCE_TELEMETRY", "1").strip().lower()
            if enabled not in {"0", "false", "no", "off"}:
                interval = float(self.environ.get("MCB_RESOURCE_SAMPLE_INTERVAL_MS", "250"))
                return ResourceSamplingProvider(
                    provider, fetch=native_resource_fetcher(model, self.environ),
                    runtime_aliases=(model.effective_model_id,),
                    interval_seconds=interval / 1000.0,
                    source="native:darwin:ps:pid:rss",
                )
        return provider

    def execution_metadata(self, model: ResolvedModel) -> dict:
        return self._native_metadata.get(model.model.model_key, {})

    def release(self, model: ResolvedModel) -> None:
        self._native_metadata.pop(model.model.model_key, None)
        while self._active_providers:
            provider = self._active_providers.pop()
            closer = getattr(provider, "close", None) or getattr(provider, "release", None)
            if callable(closer):
                closer()
