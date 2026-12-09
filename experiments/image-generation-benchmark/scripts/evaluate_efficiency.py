"""Prepare blind review or export an executive report from real evidence."""
from __future__ import annotations

import argparse
import json
import os
import tempfile
from pathlib import Path

from imagegen_bench.efficiency_evidence import prepare_review, read_cases
from imagegen_bench.executive import aggregate
from imagegen_bench.review_bundle import write_review_bundle


def write_json(path: Path, value: dict) -> None:
    fd, name = tempfile.mkstemp(prefix=".efficiency-", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as out:
            json.dump(value, out, indent=2, allow_nan=False)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--prepare", action="store_true")
    modes.add_argument("--evaluate", action="store_true")
    parser.add_argument("--votes", type=Path, nargs="*", default=[])
    parser.add_argument("--anchor", default="eff-flux-native-1024")
    args = parser.parse_args()
    run = args.run_dir.resolve()
    cases = read_cases(run)
    schedule = prepare_review(cases)
    if args.prepare:
        write_review_bundle(run, cases, schedule)
        write_json(run / "blind_schedule.json", schedule)
        print(f"pairs={len(schedule['pairs'])} review={run / 'efficiency_review/index.html'}")
        return 0
    saved = json.loads((run / "blind_schedule.json").read_text())
    if saved != schedule:
        parser.error("evidence changed since blind schedule was created")
    submissions = [json.loads(path.read_text()) for path in args.votes]
    result = aggregate(cases, saved, submissions, run / "independent_timings.jsonl", args.anchor)
    write_json(run / "executive.json", result)
    print(f"Executive evidence: {run / 'executive.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
