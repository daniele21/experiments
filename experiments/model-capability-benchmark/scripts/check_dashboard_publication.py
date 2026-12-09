"""Reject accidental loss of existing published runs/models before review.

This is a coverage check, not a privacy or benchmark-quality attestation.
"""
from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REL = "experiments/model-capability-benchmark/results/published/dashboard-data.json"


def coverage(bundle):
    if bundle.get("schema_version") != "1":
        raise ValueError("Unsupported snapshot schema")
    overview = bundle["overview"]
    for key in ("models", "capabilities", "cells", "runs"):
        if not isinstance(overview[key], list):
            raise ValueError(f"Invalid overview {key}")
    for key in ("models", "capabilities", "runs"):
        if not isinstance(bundle[key], dict):
            raise ValueError(f"Invalid {key} map")
    return set(bundle["models"]), set(bundle["runs"])


def compare_coverage(prior, candidate, required_models=()):
    old_models, old_runs = coverage(prior)
    new_models, new_runs = coverage(candidate)
    model_keys = {row["model_key"] for row in candidate["overview"]["models"]
                  if row["model_signature"] in new_models}
    missing_models = sorted(old_models - new_models)
    missing_required_models = sorted(set(required_models) - model_keys)
    missing_runs = sorted(old_runs - new_runs)
    return {
        "prior_models": len(old_models), "candidate_models": len(new_models),
        "prior_runs": len(old_runs), "candidate_runs": len(new_runs),
        "missing_models": missing_models,
        "missing_required_models": missing_required_models,
        "missing_runs": missing_runs,
        "coverage_ok": not (missing_models or missing_required_models or missing_runs),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline-ref", default="origin/main")
    parser.add_argument("--snapshot", type=Path, default=ROOT / "results/published/dashboard-data.json")
    parser.add_argument("--require-model", action="append", default=[], help="Required registry model key (not model signature)")
    args = parser.parse_args()
    prior = json.loads(subprocess.check_output(
        ["git", "-C", str(ROOT), "show", f"{args.baseline_ref}:{REL}"], text=True
    ))
    candidate = json.loads(args.snapshot.read_text())
    report = compare_coverage(prior, candidate, args.require_model)
    print(json.dumps(report, indent=2))
    return int(not report["coverage_ok"])


if __name__ == "__main__":
    raise SystemExit(main())
