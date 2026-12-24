"""Re-review saved coding outputs with no candidate inference or mutation of run evidence."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from model_capability_bench.coding import judge
from model_capability_bench.coding.evaluate import MAX_CODE_CHARS, analyse
from model_capability_bench.coding.prepare import OUTPUT
from model_capability_bench.suite import load_capability_suite

ROOT = Path(__file__).resolve().parents[3]


def records(path):
    with path.open() as file:
        for line in file:
            yield json.loads(line)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument(
        "--output", type=Path, required=True, help="New private JSONL file, not a run evidence file"
    )
    parser.add_argument(
        "--judge-model", help="Optional alternate judge; experimental evidence, not canonical"
    )
    args = parser.parse_args()
    run_dir = args.run_dir.resolve()
    output = args.output.resolve()
    if output.is_relative_to(run_dir):
        raise ValueError("Re-review output must be separate from the immutable run")
    suite = load_capability_suite(ROOT, suite_name="coding")
    suite.datasets.get("advanced-coding-v1")._path()
    task = suite.tasks.get("coding")
    model = args.judge_model or task.spec.options["judge_model"]
    judge.enforce_config()
    problems = {c["sample_id"]: c["input"] for c in json.loads(OUTPUT.read_text())["cases"]}
    # Only evaluated attempts; preserve run/case/attempt IDs and content hashes.
    evaluated = {
        (e["case_id"], e["attempt"])
        for e in records(run_dir / "evaluation.jsonl")
        if e["record"].get("task_id") == "coding"
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as file:
        for item in records(run_dir / "raw.jsonl"):
            r = item["record"]
            if (item["case_id"], item["attempt"]) not in evaluated or r.get("task_id") != "coding":
                continue
            normalized = r.get("normalized_output")
            code = normalized.get("code") if isinstance(normalized, dict) else None
            if (
                not r.get("valid")
                or not isinstance(code, str)
                or len(code) > MAX_CODE_CHARS
                or not code.strip()
                or not analyse(code)["syntax_valid"]
            ):
                continue
            result = judge.review_code(problems[r["sample_id"]], code, model=model)
            record = {
                "source_run_id": r["run_id"],
                "case_id": item["case_id"],
                "attempt": item["attempt"],
                "sample_id": r["sample_id"],
                "candidate_sha256": hashlib.sha256(code.encode()).hexdigest(),
                "review": result,
                "canonical": False,
            }
            file.write(json.dumps(record, ensure_ascii=False) + "\n")
            file.flush()
    print(f"Review evidence written to {output}; not included in canonical dashboard scores")


if __name__ == "__main__":
    main()
