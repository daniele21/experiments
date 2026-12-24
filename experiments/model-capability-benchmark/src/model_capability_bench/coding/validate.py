"""Validate all available reference solutions in the Docker sandbox, without LLM calls."""

from __future__ import annotations

import json
from pathlib import Path

from model_capability_bench.coding.evaluate import evaluate_functional
from model_capability_bench.coding.prepare import OUTPUT
from model_capability_bench.coding.sandbox import preflight
from model_capability_bench.suite import load_capability_suite

ROOT = Path(__file__).resolve().parents[3]


def main():
    suite = load_capability_suite(ROOT, suite_name="coding")
    suite.datasets.get("advanced-coding-v1")._path()
    options = suite.tasks.get("coding").spec.options
    image = options["sandbox_image"]
    timeout = options["sandbox_timeout_seconds"]
    preflight(image)
    results = []
    for case in json.loads(OUTPUT.read_text())["cases"]:
        expected = case["expected"]
        reference = expected.get("reference")
        if reference is None:
            results.append(
                {"sample_id": case["sample_id"], "status": "upstream_tests_no_reference"}
            )
            continue
        tested = evaluate_functional(reference, expected, image=image, timeout=timeout)
        results.append(
            {
                "sample_id": case["sample_id"],
                "status": "pass" if tested["pass_at_1"] else "failed",
                "test_pass_rate": tested["test_pass_rate"],
            }
        )
        print(json.dumps(results[-1]), flush=True)
    print(
        json.dumps(
            {
                "reference_passed": sum(r["status"] == "pass" for r in results),
                "reference_failed": sum(r["status"] == "failed" for r in results),
                "no_reference": sum(r["status"] == "upstream_tests_no_reference" for r in results),
            },
            indent=2,
        )
    )
    return int(any(r["status"] == "failed" for r in results))


if __name__ == "__main__":
    raise SystemExit(main())
