from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from benchmark_core import (
    BenchmarkSuiteSpec,
    DatasetProfileSpec,
    DatasetRegistry,
    RegistryBundle,
    ResolvedCapability,
    TaskRegistry,
    load_dataset_profiles,
    load_registry,
    load_suite_spec,
    validate_suite,
)

from model_capability_bench.datasets import build_dataset_registry
from model_capability_bench.tasks import build_task_registry

CAPABILITY_ALIASES: Mapping[str, str] = {
    "mathematics": "mathematical-reasoning",
    "math": "mathematical-reasoning",
    "mathematics-v3": "mathematical-reasoning",
    "math-v3": "mathematical-reasoning",
    "mathematical-reasoning-v3": "mathematical-reasoning",
    "mathematics-v2": "mathematical-reasoning-v2",
    "math-v2": "mathematical-reasoning-v2",
}


def resolve_capability_id(capability_id: str) -> str:
    """Resolve capability alias (e.g. 'mathematics' -> 'mathematical-reasoning')."""
    return CAPABILITY_ALIASES.get(capability_id.strip(), capability_id.strip())


@dataclass(frozen=True)
class CapabilityMatrixArm:
    model_key: str
    capability_id: str
    task_id: str
    dataset_id: str
    runtime_key: str
    provider_key: str


@dataclass(frozen=True)
class CapabilitySuiteBundle:
    root: Path
    suite: BenchmarkSuiteSpec
    resolved_capabilities: tuple[ResolvedCapability, ...]
    models: RegistryBundle
    tasks: TaskRegistry
    datasets: DatasetRegistry
    profiles: Mapping[str, DatasetProfileSpec]

    def plan_matrix(
        self,
        *,
        model_keys: Sequence[str] | None = None,
        capability_ids: Sequence[str] | None = None,
    ) -> tuple[CapabilityMatrixArm, ...]:
        models = self.models.select(model_keys=model_keys)
        resolved_requested_ids = (
            tuple(resolve_capability_id(c) for c in capability_ids)
            if capability_ids is not None
            else None
        )
        selected_capabilities = (
            self.resolved_capabilities
            if resolved_requested_ids is None
            else tuple(
                capability
                for capability in self.resolved_capabilities
                if capability.spec.capability_id in set(resolved_requested_ids)
            )
        )
        if resolved_requested_ids is not None:
            requested = list(dict.fromkeys(resolved_requested_ids))
            found = {item.spec.capability_id for item in selected_capabilities}
            missing = [capability_id for capability_id in requested if capability_id not in found]
            if missing:
                raise ValueError(
                    "Unknown capability IDs: " + ", ".join(missing)
                )

        arms: list[CapabilityMatrixArm] = []
        for model in models:
            for capability in selected_capabilities:
                self.tasks.validate_model(capability.spec.task_id, model.model)
                for dataset_id in capability.spec.dataset_ids:
                    arms.append(
                        CapabilityMatrixArm(
                            model_key=model.model.model_key,
                            capability_id=capability.spec.capability_id,
                            task_id=capability.spec.task_id,
                            dataset_id=dataset_id,
                            runtime_key=model.runtime.runtime_key,
                            provider_key=model.provider.provider_key,
                        )
                    )
        return tuple(arms)


def load_capability_suite(root: str | Path, *, suite_name: str = "core") -> CapabilitySuiteBundle:
    root_path = Path(root)
    if suite_name not in {"core", "advanced", "coding"}:
        raise ValueError(f"Unknown suite: {suite_name}")
    suffix = "" if suite_name == "core" else f"-{suite_name}"
    models = load_registry(root_path / "models.yaml")
    tasks = build_task_registry(root_path / f"tasks{suffix}.yaml")
    datasets = build_dataset_registry(root_path / f"datasets{suffix}.yaml")
    profiles = load_dataset_profiles(root_path / f"profiles{suffix}.yaml")
    suite = load_suite_spec(root_path / f"suite{suffix}.yaml")
    resolved = validate_suite(
        suite,
        tasks=tasks,
        datasets=datasets,
        profiles=profiles,
    )
    if suite_name == "coding":
        task = tasks.get("coding").spec
        options = dict(task.options)
        contract = dict(resolved[0].spec.options.get("coding_contract", {}))
        if (
            options != contract
            or options.get("review_mode") != "deferred"
            or task.evaluator_id != "isolated-functional-and-static"
            or task.evaluator_version != "2"
            or suite.version != "2"
        ):
            raise ValueError("Coding evaluation contract changed; version the suite and evaluator")
    return CapabilitySuiteBundle(
        root=root_path,
        suite=suite,
        resolved_capabilities=resolved,
        models=models,
        tasks=tasks,
        datasets=datasets,
        profiles=profiles,
    )
