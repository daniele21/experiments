from __future__ import annotations

import argparse
import os
from pathlib import Path

from imagegen_bench.upscale_run import build_upscale_comparison_run


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build a low-res base + Kandinsky x2/x4 upscaling comparison run"
    )
    parser.add_argument("--run-dir", type=Path, required=True, help="Source run directory")
    parser.add_argument("--output-dir", type=Path, required=True, help="Output results root")
    parser.add_argument("--base-size", type=int, default=256, help="Low-res base square size in px")
    parser.add_argument("--scales", default="2,4", help="Comma-separated upscale factors (1,2,4)")
    parser.add_argument("--creativity", type=int, default=5, help="ImageSR creativity (0-8)")
    parser.add_argument("--models", default="", help="Optional comma-separated source model_keys")
    parser.add_argument("--prompts", default="", help="Optional comma-separated prompt_ids")
    parser.add_argument("--device", default="auto", choices=["auto", "mps", "cuda", "cpu"])
    parser.add_argument("--weights-path", type=Path, default=None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    scales = [int(item.strip()) for item in args.scales.split(",") if item.strip()]
    model_keys = [item.strip() for item in args.models.split(",") if item.strip()] or None
    prompt_ids = [item.strip() for item in args.prompts.split(",") if item.strip()] or None
    summary = build_upscale_comparison_run(
        args.run_dir,
        output_dir=args.output_dir,
        base_size=args.base_size,
        scales=scales,
        creativity=args.creativity,
        model_keys=model_keys,
        prompt_ids=prompt_ids,
        device=args.device,
        weights_path=args.weights_path,
        environ=os.environ,
    )
    print(
        f"run_id={summary['run_id']} profile={summary['profile']} "
        f"rows={summary['rows_written']} valid_sr={summary['valid_sr']}/{summary['total_sr']} "
        f"run_dir={summary['run_dir']}"
    )
    return 0 if summary["valid_sr"] == summary["total_sr"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
