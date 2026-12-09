from __future__ import annotations

import runpy
from pathlib import Path

compare_coverage = runpy.run_path(
    str(Path(__file__).resolve().parents[1] / "scripts/check_dashboard_publication.py")
)["compare_coverage"]


def _bundle(models, runs):
    return {
        "schema_version": "1",
        "overview": {
            "models": [{"model_signature": signature, "model_key": key}
                       for signature, key in models.items()],
            "capabilities": [], "cells": [], "runs": [],
        },
        "models": {signature: {} for signature in models},
        "capabilities": {}, "runs": {run: {} for run in runs},
    }


def test_required_model_key_is_not_confused_with_signature():
    prior = _bundle({"model:old": "old"}, ["r1"])
    candidate = _bundle({"model:old": "old", "model:new": "qwen4-35b-a3b-dwarfstar-q4"}, ["r1", "r2"])
    report = compare_coverage(prior, candidate, ["qwen4-35b-a3b-dwarfstar-q4"])
    assert report["coverage_ok"]
    assert report["missing_required_models"] == []


def test_rejects_lost_signature_even_when_model_key_remains_and_missing_runs():
    prior = _bundle({"model:old": "same"}, ["r1"])
    candidate = _bundle({"model:new": "same"}, ["r2"])
    report = compare_coverage(prior, candidate, ["qwen4"])
    assert not report["coverage_ok"]
    assert report["missing_models"] == ["model:old"]
    assert report["missing_required_models"] == ["qwen4"]
    assert report["missing_runs"] == ["r1"]
