from __future__ import annotations

import argparse
import os
from pathlib import Path

from imagegen_bench.showcase_imagesr import DEFAULT_USE_CASES, build_imagesr_showcase_run


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate a visual Kandinsky ImageSR 2.0 showcase run (x2, x4, JPEG restore, deblur)"
    )
    parser.add_argument("--run-dir", type=Path, required=True, help="Source run directory")
    parser.add_argument("--output-dir", type=Path, required=True, help="Output results root")
    parser.add_argument("--source-model", default=None, help="Optional source model_key filter")
    parser.add_argument(
        "--prompts",
        default="",
        help="Optional comma-separated source prompt_ids (e.g. photo-004,text-004)",
    )
    parser.add_argument(
        "--use-cases",
        default=",".join(DEFAULT_USE_CASES),
        help="Comma-separated use cases: sr_x2_from_512,sr_x4_from_256,restore_jpeg_q15,restore_blur",
    )
    parser.add_argument("--creativity-low", type=int, default=4)
    parser.add_argument("--creativity-high", type=int, default=7)
    parser.add_argument("--device", default="auto", choices=["auto", "mps", "cuda", "cpu"])
    parser.add_argument("--weights-path", type=Path, default=None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    prompt_ids = [item.strip() for item in args.prompts.split(",") if item.strip()] or None
    use_cases = [item.strip() for item in args.use_cases.split(",") if item.strip()]
    summary = build_imagesr_showcase_run(
        args.run_dir,
        output_dir=args.output_dir,
        environ=os.environ,
        source_model_key=args.source_model,
        prompt_ids=prompt_ids,
        use_cases=use_cases,
        creativity_levels=(args.creativity_low, args.creativity_high),
        device=args.device,
        weights_path=args.weights_path,
    )
    print(
        f"run_id={summary['run_id']} rows={summary['rows_written']} "
        f"valid_sr={summary['valid_sr']}/{summary['total_sr']} run_dir={summary['run_dir']}"
    )
    return 0 if summary["valid_sr"] == summary["total_sr"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
