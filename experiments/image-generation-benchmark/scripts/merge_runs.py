from __future__ import annotations

import argparse
from pathlib import Path

from imagegen_bench.merge_runs import merge_benchmark_runs


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Merge multiple completed image-generation benchmark runs into one run"
    )
    parser.add_argument(
        "--run-dirs",
        required=True,
        help="Comma-separated source run directories",
    )
    parser.add_argument("--output-dir", type=Path, required=True, help="Output results root")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    run_dirs = [Path(item.strip()) for item in args.run_dirs.split(",") if item.strip()]
    summary = merge_benchmark_runs(run_dirs, output_dir=args.output_dir)
    print(
        f"run_id={summary['run_id']} rows={summary['rows_written']} "
        f"models={','.join(summary['models'])} run_dir={summary['run_dir']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
