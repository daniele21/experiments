"""Opt-in, versioned publisher-recommended sampling for reviewed model aliases.

No network lookup, fuzzy inheritance, guessed parameters, or silent fallback.
Only specified card settings are overridden; independent experimental budgets
and the existing runtime defaults for unspecified settings remain unchanged.
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from typing import Any

SAMPLING_KEYS = {"temperature", "top_p", "top_k", "min_p", "presence_penalty", "repeat_penalty"}


def validate_settings(settings: dict[str, Any]) -> None:
    if not isinstance(settings, dict) or not settings or set(settings) - SAMPLING_KEYS:
        raise ValueError("Invalid model-card sampling keys")
    for key, value in settings.items():
        if type(value) not in (int, float) or not math.isfinite(value):
            raise ValueError(f"Invalid model-card value: {key}")
        if key == "top_k" and (type(value) is not int or value < 1):
            raise ValueError("top_k must be a positive integer in reviewed profiles")
        if key == "temperature" and value < 0:
            raise ValueError("temperature must be nonnegative")
        if key in {"top_p", "min_p"} and not 0 <= value <= 1:
            raise ValueError(f"{key} must be in [0,1]")
        if key == "presence_penalty" and not -2 <= value <= 2:
            raise ValueError("presence_penalty must be in [-2,2]")
        if key == "repeat_penalty" and value <= 0:
            raise ValueError("repeat_penalty must be positive")


def load_card_profiles(root: Path) -> dict[str, dict[str, Any]]:
    raw = json.loads((root / "model-card-sampling.json").read_text(encoding="utf-8"))
    if raw.get("schema_version") != 1 or not raw.get("retrieved_on"):
        raise ValueError("Unsupported or undated model-card registry")
    by_model = {}
    seen_ids = set()
    for profile in raw["profiles"]:
        if profile["id"] in seen_ids:
            raise ValueError(f"Duplicate model-card profile: {profile['id']}")
        seen_ids.add(profile["id"])
        if not profile["source"].startswith("https://huggingface.co/") or not profile["scope"]:
            raise ValueError("Model-card profile lacks source or scope")
        validate_settings(profile["settings"])
        for key in profile["model_keys"]:
            if key in by_model:
                raise ValueError(f"Duplicate model-card assignment: {key}")
            by_model[key] = {**profile, "retrieved_on": profile.get("retrieved_on", raw["retrieved_on"])}
    return by_model


def resolve_card_sampling(root: Path, model_keys: tuple[str, ...]) -> tuple[dict, dict]:
    """The runner currently owns one inference config per run, not per model."""
    if len(model_keys) != 1:
        raise ValueError("Model-card sampling requires one model per run; use separate runs in the same campaign")
    model_key = model_keys[0]
    profile = load_card_profiles(root).get(model_key)
    if profile is None:
        raise ValueError(f"No reviewed model-card profile for {model_key}; use legacy explicitly or review the card")
    settings = dict(profile["settings"])
    metadata = {k: v for k, v in profile.items() if k != "model_keys"}
    metadata["unspecified_settings"] = sorted(SAMPLING_KEYS - set(settings))
    return settings, {"sampling_policy": "model-card", "model_card_profile": metadata}


def card_configuration_id(inference: dict, metadata: dict) -> str:
    payload = json.dumps({"inference": inference, "sampling": metadata}, sort_keys=True, separators=(",", ":"))
    return "model-card-" + hashlib.sha256(payload.encode()).hexdigest()[:16]


def matches_reviewed_card(root: Path, model_key: str, provenance: dict) -> bool:
    """Authenticate the exact persisted card against current or archived reviews.

    Preserve older configurations by retaining their full profiles, including
    their original retrieved_on value, in historical_profiles when superseded.
    Historical reviews are admission-only, never used to launch a new run.
    """
    try:
        _, current = resolve_card_sampling(root, (model_key,))
    except ValueError:
        current = None
    if provenance == current and current is not None:
        return True
    raw = json.loads((root / "model-card-sampling.json").read_text(encoding="utf-8"))
    for profile in raw.get("historical_profiles", []):
        if model_key not in profile["model_keys"]:
            continue
        if not profile.get("retrieved_on") or not profile.get("scope") or not profile["source"].startswith("https://huggingface.co/"):
            continue
        validate_settings(profile["settings"])
        metadata = {k: v for k, v in profile.items() if k != "model_keys"}
        metadata["unspecified_settings"] = sorted(SAMPLING_KEYS - set(profile["settings"]))
        if provenance == {"sampling_policy": "model-card", "model_card_profile": metadata}:
            return True
    return False
