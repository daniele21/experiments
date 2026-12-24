"""Shared public snapshot coverage checks."""

def coverage(bundle):
    if bundle.get("schema_version") != "1":
        raise ValueError("Unsupported snapshot schema")
    overview = bundle["overview"]
    for key in ("models", "capabilities", "cells", "runs"):
        if not isinstance(overview[key], list):
            raise ValueError(f"Invalid overview {key}")  # noqa: TRY004 - invalid snapshot schema
    for key in ("models", "capabilities", "runs"):
        if not isinstance(bundle[key], dict):
            raise ValueError(f"Invalid {key} map")  # noqa: TRY004 - invalid snapshot schema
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
