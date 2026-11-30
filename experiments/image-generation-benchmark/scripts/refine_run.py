from __future__ import annotations

import argparse
import os
from pathlib import Path

from imagegen_bench.refine import refine_existing_run


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Apply Kandinsky ImageSR 2.0 GGUF refinement to an existing benchmark run"
    )
    parser.add_argument("--run-dir", type=Path, required=True, help="Existing run directory")
    parser.add_argument("--output-dir", type=Path, required=True, help="Output results root")
    parser.add_argument(
        "--models",
        default="",
        help="Optional comma-separated model_keys from the source run to include/refine",
    )
    parser.add_argument("--creativity", type=int, default=4, help="ImageSR creativity (0-8)")
    parser.add_argument("--upscale-factor", type=int, default=1, choices=[1, 2, 4])
    parser.add_argument("--device", default="auto", choices=["auto", "mps", "cuda", "cpu"])
    parser.add_argument("--weights-path", type=Path, default=None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    model_keys = [item.strip() for item in args.models.split(",") if item.strip()] or None
    summary = refine_existing_run(
        args.run_dir,
        output_dir=args.output_dir,
        environ=os.environ,
        model_keys=model_keys,
        creativity=args.creativity,
        upscale_factor=args.upscale_factor,
        device=args.device,
        weights_path=args.weights_path,
    )
    print(
        f"run_id={summary['run_id']} base_rows={summary['base_rows']} "
        f"refined_rows={summary['refined_rows']} valid_refined={summary['valid_refined']} "
        f"run_dir={summary['run_dir']}"
    )
    return 0 if summary["valid_refined"] == summary["refined_rows"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
