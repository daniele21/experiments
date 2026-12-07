"""Plan or explicitly run the local efficiency or high-resolution experiment."""
from __future__ import annotations

import argparse
import json
import os
from dataclasses import replace
from pathlib import Path
from urllib.parse import urlparse

from imagegen_bench.pipelines import HIGHRES_PROFILES, LOCAL_PROFILES, build_local_plan, describe_plan


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=LOCAL_PROFILES, default="efficiency_smoke")
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--dry-run", action="store_true")
    modes.add_argument("--check-local", action="store_true",
                       help="Read-only check of local model residency, files and dependencies")
    modes.add_argument("--preflight", action="store_true",
                       help="Generate one actual sample per arm to verify decoded dimensions")
    modes.add_argument("--execute", action="store_true")
    parser.add_argument("--output-dir", type=Path, default=Path("results"))
    parser.add_argument("--capability-report", type=Path)
    parser.add_argument("--resume", type=Path, help="Resume a checkpointed run with the same profile and capabilities")
    parser.add_argument("--manage-local-models", action="store_true",
                        help="Allow switching benchmark models on a dedicated Korgis admin instance")
    args = parser.parse_args()
    if args.resume and not args.execute:
        parser.error("--resume requires --execute")
    root = Path(__file__).resolve().parents[1]
    plan = build_local_plan(root, args.profile)
    description = describe_plan(plan)
    allowed_generators = {m.model_id for m in plan.models if m.provider_type == "korgis-image"}
    if args.dry_run:
        print(json.dumps(description, indent=2, default=str))
        return 0

    from imagegen_bench.interpolation import efficiency_provider_factory
    from imagegen_bench.runner import execute_run_plan

    endpoint = urlparse(os.environ.get("KORGIS_BASE_URL", ""))
    if endpoint.scheme not in ("http", "https") or endpoint.hostname not in (
        "localhost", "127.0.0.1", "::1",
    ):
        parser.error("Set KORGIS_BASE_URL to a loopback Korgis endpoint")
    if args.check_local:
        from imagegen_bench.local_residency import http_request
        from imagegen_bench.readiness import inspect_readiness

        report = inspect_readiness(
            plan, os.environ,
            http_request(os.environ["KORGIS_BASE_URL"], os.environ.get("KORGIS_API_KEY"), timeout=5),
            managed=args.manage_local_models, output_dir=args.output_dir,
        )
        print(json.dumps(report, indent=2))
        return 0 if report["ready_for_probe"] else 1
    if args.profile in HIGHRES_PROFILES and not args.manage_local_models:
        parser.error("highres live runs require a dedicated managed Korgis instance to release generators before 4K SR")
    # Require explicit live capability results before any full experiment.
    arm_specs = description["arms"]
    if args.preflight:
        if not args.capability_report:
            parser.error("--preflight requires --capability-report for its output")
        if args.capability_report.exists():
            parser.error("capability report already exists; choose a fresh path")
        plan = replace(plan, prompts=plan.prompts[:1], outputs_per_prompt=1)
    else:
        if not args.capability_report:
            parser.error("--execute requires a capability report from --preflight")
        report = json.loads(args.capability_report.read_text())
        if report.get("arm_specs") != arm_specs:
            parser.error("capability report does not match the resolved pipeline configuration")
        valid = set(report.get("verified_arms", []))
        if not valid <= {m.model_key for m in plan.models}:
            parser.error("capability report contains unknown arms")
        if args.profile in HIGHRES_PROFILES and valid != {m.model_key for m in plan.models}:
            parser.error("highres requires all verified arms; inspect the preflight failures")
        original = plan.models
        plan = replace(plan, models=tuple(
            m for m in original if m.model_key in valid
            and (not m.base_model_key or m.base_model_key in valid)
        ))
        excluded = [m.model_key for m in original if m not in plan.models]
        print("Excluded unverified arms:", ", ".join(excluded) or "none", flush=True)
        if not any(m.benchmark_mapping["final_candidate"] for m in plan.models):
            parser.error("no verified final pipelines")
    provider_factory = efficiency_provider_factory
    if args.manage_local_models:
        from imagegen_bench.local_residency import ResidencyManager, http_request

        manager = ResidencyManager(
            http_request(os.environ["KORGIS_BASE_URL"], os.environ.get("KORGIS_API_KEY")),
            allowed_generators,
        )

        def provider_factory(model, store, environ):
            if model.provider_type == "korgis-image":
                manager.ensure(model.model_id)
            elif args.profile in HIGHRES_PROFILES and model.provider_type == "kandinsky-imagesr":
                manager.release_generators()
            return efficiency_provider_factory(model, store, environ)

    # No claim of measured cold/warm E2E: this is cached quality-generation mode.
    rows = execute_run_plan(
        plan, output_dir=args.output_dir, environ=os.environ,
        provider_factory=provider_factory,
        checkpoint=True, resume_dir=args.resume,
    )
    verified = [r["model_key"] for r in rows if r["valid"]]
    if args.preflight:
        args.capability_report.parent.mkdir(parents=True, exist_ok=True)
        with args.capability_report.open("x") as handle:
            json.dump({
                "version": 1, "scope": "decoded output size and source hash only",
                "arm_specs": arm_specs, "verified_arms": verified,
                "failures": [{"key": r["model_key"], "reason": r["error_message"]}
                             for r in rows if not r["valid"]],
                "run_id": rows[0]["run_id"] if rows else None,
            }, handle, indent=2, default=str)
    print(f"completed={len(rows)} valid={len(verified)}", flush=True)
    return 0 if len(verified) == len(rows) else 1


if __name__ == "__main__":
    raise SystemExit(main())
