from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, replace
from pathlib import Path

from benchmark_core import ConfigError, load_yaml_mapping, seeded_random

from imagegen_bench.config import ResolvedImageModel, resolve_image_models
from imagegen_bench.prompts import PromptCase, load_prompt_cases


@dataclass(frozen=True)
class ImageRunPlan:
    suite_id: str
    profile_id: str
    seed: int
    models: tuple[ResolvedImageModel, ...]
    prompts: tuple[PromptCase, ...]
    outputs_per_prompt: int = 1


def build_run_plan(
    root: Path,
    *,
    model_keys: Sequence[str],
    profile_id: str,
) -> ImageRunPlan:
    suite_payload = load_yaml_mapping(root / "suite.yaml", required=True)
    suite = suite_payload.get("suite")
    if not isinstance(suite, dict):
        raise ConfigError("suite.yaml requires a suite mapping")

    suite_id = str(suite.get("id", "")).strip()
    prompt_suite_path = str(suite.get("prompt_suite", "")).strip()
    if not suite_id or not prompt_suite_path:
        raise ConfigError("suite id and prompt_suite are required")

    profile_payload = load_yaml_mapping(
        root / "profiles" / f"{profile_id}.yaml",
        required=True,
    )
    profile = profile_payload.get("profile")
    if not isinstance(profile, dict):
        raise ConfigError(f"profile {profile_id!r} requires a profile mapping")
    if str(profile.get("id", "")).strip() != profile_id:
        raise ConfigError(f"profile id mismatch for {profile_id!r}")

    seed = int(profile["seed"])
    profile_prompt_suite = str(profile.get("prompt_suite") or "").strip()
    effective_prompt_suite = profile_prompt_suite or prompt_suite_path
    outputs_per_prompt = profile.get("outputs_per_prompt", 1)
    if (not isinstance(outputs_per_prompt, int) or isinstance(outputs_per_prompt, bool)
            or outputs_per_prompt <= 0):
        raise ConfigError(f"{profile_id}: outputs_per_prompt must be a positive integer")
    category_limits = profile.get("categories")
    if not isinstance(category_limits, dict) or not category_limits:
        raise ConfigError(f"profile {profile_id!r} requires category limits")

    all_prompts = load_prompt_cases(root / effective_prompt_suite)
    by_category: dict[str, list[PromptCase]] = defaultdict(list)
    for prompt in all_prompts:
        by_category[prompt.category].append(prompt)

    rng = seeded_random(seed)
    selected: list[PromptCase] = []
    for category, raw_limit in category_limits.items():
        available = sorted(by_category.get(str(category), []), key=lambda item: item.prompt_id)
        limit = int(raw_limit)
        if limit <= 0:
            raise ConfigError(f"{profile_id}: category limit must be > 0 for {category}")
        if limit > len(available):
            raise ConfigError(
                f"{profile_id}: requested {limit} prompts for {category}, "
                f"only {len(available)} available"
            )
        indices = list(range(len(available)))
        rng.shuffle(indices)
        selected.extend(available[index] for index in sorted(indices[:limit]))

    models = list(resolve_image_models(root, model_keys))
    raw_generation_overrides = profile.get("generation_overrides", {})
    if not isinstance(raw_generation_overrides, dict):
        raise ConfigError(
            f"profile {profile_id!r} generation_overrides must be a mapping"
        )

    def _apply_override(target: ResolvedImageModel) -> ResolvedImageModel:
        updated = target
        if target.base_model is not None:
            updated = replace(updated, base_model=_apply_override(target.base_model))
        raw_override = raw_generation_overrides.get(target.model_key)
        if raw_override is None:
            return updated
        if not isinstance(raw_override, dict):
            raise ConfigError(
                f"profile {profile_id!r} generation override for "
                f"{target.model_key!r} must be a mapping"
            )
        merged_generation = {
            **dict(target.generation),
            **{str(key): value for key, value in raw_override.items()},
        }
        return replace(updated, generation=merged_generation)

    for index, model in enumerate(models):
        models[index] = _apply_override(model)

    return ImageRunPlan(
        suite_id=suite_id,
        profile_id=profile_id,
        seed=seed,
        models=tuple(models),
        prompts=tuple(selected),
        outputs_per_prompt=outputs_per_prompt,
    )
