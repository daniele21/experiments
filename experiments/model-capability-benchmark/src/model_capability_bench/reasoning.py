"""Controlled reasoning experiments: never conflate effort, budget, or completion cap."""
from collections.abc import Mapping
from typing import Any

REASONING_KEYS = {"reasoning_effort", "reasoning_budget"}


def requested_reasoning(metadata: Mapping[str, Any], inference: Mapping[str, Any]) -> dict[str, Any]:
    # Legacy comparison controls for other providers retain their existing contract.
    fixed = metadata.get("chat_controls", {}) if metadata.get("reasoning_policy") == "explicit" else {}
    result = {k: v for k, v in fixed.items() if k in REASONING_KEYS}
    for key in REASONING_KEYS.intersection(inference):
        if key in result and result[key] != inference[key]:
            raise ValueError("Reasoning sweep conflicts with fixed model arm; select the base model")
        result[key] = inference[key]
    return result


def validate_runtime_reasoning(requested: Mapping[str, Any], health: Mapping[str, Any]) -> None:
    controls = health.get("reasoning_controls") or {}
    if "reasoning_effort" in requested and requested["reasoning_effort"] not in controls.get("effort_levels", []):
        raise ValueError("Korgis does not advertise requested reasoning_effort; update runtime/registry")
    if "reasoning_budget" in requested and controls.get("budget_supported") is not True:
        raise ValueError("Korgis does not advertise a reasoning budget for this model/parser")
