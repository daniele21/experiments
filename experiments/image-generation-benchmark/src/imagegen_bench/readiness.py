"""Read-only local readiness diagnostics; no model loads or inference."""
from __future__ import annotations

import importlib.util
import shutil
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

import httpx

from imagegen_bench.planning import ImageRunPlan
from imagegen_bench.providers.kandinsky_imagesr import resolve_kandinsky_imagesr_weights

MODULES = ("PIL", "torch", "diffusers", "accelerate", "transformers",
           "huggingface_hub", "gguf", "kandinsky_image_sr")


def inspect_readiness(
    plan: ImageRunPlan,
    environ: Mapping[str, str],
    request: Callable[[str, str, dict | None], dict],
    *,
    managed: bool,
    module_available: Callable[[str], bool] = lambda name: importlib.util.find_spec(name) is not None,
    output_dir: Path,
) -> dict[str, Any]:
    blockers = []
    warnings = []
    wanted = {m.model_id for m in plan.models if m.provider_type == "korgis-image"}
    residents: set[str] = set()
    registry: dict[str, dict] = {}
    try:
        residents = {row["key"] for row in request("GET", "/v1/models", None)["data"]}
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        blockers.append(f"Korgis model listing unavailable: {type(exc).__name__}")
    if managed:
        try:
            registry = {row["key"]: row for row in
                        request("GET", "/api/v1/models/registry", None)["models"]}
            status = request("GET", "/status", None)["models"]
            for key in residents:
                count = status.get(key, {}).get("active_requests")
                if not isinstance(count, int) or isinstance(count, bool) or count != 0:
                    blockers.append(f"Korgis resident is busy or request count unknown: {key}")
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            blockers.append(f"Korgis admin API unavailable: {type(exc).__name__}")
        if residents - wanted:
            blockers.append("Dedicated Korgis has unrelated resident models")
        for key in sorted(wanted):
            entry = registry.get(key, {})
            if entry.get("backend") != "stable_diffusion_cpp_image" or not (
                entry.get("downloaded") is True or entry.get("resident") is True
            ):
                blockers.append(f"Generator not registered/installed: {key}")
    else:
        for key in sorted(wanted - residents):
            blockers.append(f"Generator not resident: {key}")
    needs_sr = any(m.provider_type == "kandinsky-imagesr" for m in plan.models)
    modules = {name: module_available(name) for name in (MODULES if needs_sr else ("PIL",))}
    for name, available in modules.items():
        if not available:
            blockers.append(f"Missing Python module: {name}")
    weights = {}
    for model in plan.models:
        if model.provider_type != "kandinsky-imagesr":
            continue
        path = resolve_kandinsky_imagesr_weights(
            generation_options=model.generation, environ=environ,
            model_path_env=model.model_path_env,
        )
        present = path.is_file() and path.stat().st_size > 0
        weights[model.model_key] = {
            "filename": path.name, "present": present,
            "factor": model.generation["upscale_factor"],
        }
        if not present:
            blockers.append(f"Missing/non-empty GGUF required for {model.model_key}: {path.name}")
    if needs_sr:
        warnings.append("GGUF existence does not establish support for all upscale factors.")
        warnings.append("Python module presence does not establish a working SR runtime or memory fit.")
    ancestor = output_dir.resolve()
    while not ancestor.exists():
        ancestor = ancestor.parent
    free = shutil.disk_usage(ancestor).free
    return {
        "ready_for_probe": not blockers, "managed": managed,
        "resident_generators": sorted(residents), "required_generators": sorted(wanted),
        "modules": modules, "weights": weights, "disk_free_bytes": free,
        "blockers": blockers, "warnings": warnings,
        "inference_calls": 0, "scope": "read_only_prerequisites_not_capability_validation",
    }
