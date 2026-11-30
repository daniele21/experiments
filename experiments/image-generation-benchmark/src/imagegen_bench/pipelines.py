"""Resolve resolution-specific native inputs and treatments using existing providers."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any

import yaml

from imagegen_bench.config import ResolvedImageModel, resolve_image_models
from imagegen_bench.planning import ImageRunPlan, build_run_plan

PROFILES = ("efficiency_smoke", "efficiency_pilot", "efficiency_robust")


def build_efficiency_plan(root: Path, profile: str) -> ImageRunPlan:
    if profile not in PROFILES:
        raise ValueError(f"unknown efficiency profile: {profile}")
    specs = yaml.safe_load((root / "pipelines.yaml").read_text())
    target = int(specs["target_size"])
    creativity = int(specs["creativity"])
    if specs["version"] != 1 or target != 1024 or not 0 <= creativity <= 8:
        raise ValueError("unsupported pipeline specification")
    generators = specs["generators"]
    treatments = specs["treatments"]
    ids = [g["id"] for g in generators]
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate generator IDs")
    template = build_run_plan(
        root, model_keys=[g["model_key"] for g in generators], profile_id=profile,
    )
    arms: list[ResolvedImageModel] = []
    for g, model in zip(generators, template.models, strict=True):
        if model.provider_type != "korgis-image" or model.base_model is not None:
            raise ValueError("efficiency generator must be a standalone Korgis model")
        sources: dict[int, ResolvedImageModel] = {}
        for size in sorted({int(t["size"]) for t in treatments}):
            if size not in (256, 512, 1024):
                raise ValueError("unsupported configured native size")
            key = f'eff-{g["id"]}-native-{size}'
            source = replace(
                model, model_key=key,
                generation={**model.generation, "size": f"{size}x{size}"},
                benchmark_mapping={
                    **model.benchmark_mapping, "resolution": f"{size}x{size}",
                    "efficiency": True, "native_size": size,
                    "treatment": "native", "final_candidate": size == target,
                    "target_size": size,
                },
            )
            sources[size] = source
            arms.append(source)
        seen = set()
        for t in treatments:
            size, factor, method = int(t["size"]), int(t["factor"]), t["method"]
            if size * factor != target or factor not in (1, 2, 4):
                raise ValueError("treatment does not reach final target")
            key = f'eff-{g["id"]}-{t["id"]}'
            if key in seen:
                raise ValueError(f"duplicate treatment {key}")
            seen.add(key)
            source = sources[size]
            if method == "native":
                if size != target or factor != 1:
                    raise ValueError("native final must match target")
                continue
            if method == "kandinsky":
                ref, = resolve_image_models(root, [f'{g["refiner_prefix"]}-x{factor}'])
                if ref.provider_type != "kandinsky-imagesr":
                    raise ValueError("unexpected SR provider")
                generation = {
                    **ref.generation, "upscale_factor": factor, "creativity": creativity,
                }
            elif method == "lanczos":
                ref = replace(
                    model, model_id="pillow-lanczos", provider_key="pillow-lanczos",
                    provider_type="pillow-lanczos", runtime_key="pillow-local",
                    api_key_env=None, base_url_env=None, model_path_env=None,
                )
                generation = {"upscale_factor": factor, "output_format": "png"}
            else:
                raise ValueError(f"unknown treatment: {method}")
            arms.append(replace(
                ref, model_key=key, base_model_key=source.model_key, base_model=source,
                generation=generation,
                benchmark_mapping={
                    **ref.benchmark_mapping, "efficiency": True, "native_size": size,
                    "treatment": method, "final_candidate": True,
                    "target_size": target, "upscale_factor": factor,
                    "resolution": f"{target}x{target}", "base_model": source.model_key,
                },
            ))
    if len({a.model_key for a in arms}) != len(arms):
        raise ValueError("duplicate resolved arm ID")
    return replace(template, models=tuple(arms))


def describe_plan(plan: ImageRunPlan) -> dict[str, Any]:
    cases = len(plan.prompts) * plan.outputs_per_prompt
    counts = {
        method: cases * sum(m.benchmark_mapping["treatment"] == method for m in plan.models)
        for method in ("native", "kandinsky", "lanczos")
    }
    return {
        "profile": plan.profile_id, "seed": plan.seed,
        "prompts": [p.prompt_id for p in plan.prompts], "samples": plan.outputs_per_prompt,
        "counts": counts,
        "final_outputs": cases * sum(m.benchmark_mapping["final_candidate"] for m in plan.models),
        "arms": [
            {
                "key": m.model_key, "provider_model": m.model_id, "runtime": m.runtime_key,
                "source": m.base_model_key, "generation": dict(m.generation),
                "mapping": dict(m.benchmark_mapping),
                "capability": "unverified",
            }
            for m in plan.models
        ],
    }
