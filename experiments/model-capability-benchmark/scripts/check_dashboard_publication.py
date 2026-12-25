"""Reject accidental loss of existing published runs/models before review.

This is a coverage check, not a privacy or benchmark-quality attestation.
"""
from __future__ import annotations

import argparse
import json
import runpy
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REL = "experiments/model-capability-benchmark/results/published/dashboard-data.json"


# Keep this standalone script runnable without installing benchmark dependencies.
compare_coverage = runpy.run_path(str(ROOT / "src/model_capability_bench/analytics/publication_coverage.py"))["compare_coverage"]
_contract = runpy.run_path(str(ROOT / "src/model_capability_bench/analytics/public_contract.py"))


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
    report["advanced_public_contract"] = _contract["validate_advanced_contract"](candidate)
    report["advanced_scope_regressions"] = _contract["advanced_scope_regressions"](prior, candidate)
    report["coverage_ok"] &= not (report["advanced_public_contract"] or report["advanced_scope_regressions"])
    print(json.dumps(report, indent=2))
    return int(not report["coverage_ok"])


if __name__ == "__main__":
    raise SystemExit(main())
