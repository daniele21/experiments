"""Measure independent local pipeline wall time, with no cross-arm source cache."""
from __future__ import annotations

import argparse
import json
import os
import platform
import random
import time
from dataclasses import replace
from pathlib import Path
from urllib.parse import urlparse

from imagegen_bench.efficiency_evidence import digest_json, read_cases
from imagegen_bench.interpolation import efficiency_provider_factory
from imagegen_bench.pipelines import build_efficiency_plan
from imagegen_bench.runner import execute_run_plan
from imagegen_bench.resource_telemetry import TrialSampler, mac_collector, summarize_trial


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--execute", action="store_true", required=True)
    parser.add_argument("--sd-server-port", type=int, help="Optional macOS diagnostics listener port")
    args = parser.parse_args()
    if not 1 <= args.repeats <= 10:
        parser.error("repeats must be between 1 and 10")
    endpoint = urlparse(os.environ.get("KORGIS_BASE_URL", ""))
    if endpoint.scheme not in ("http", "https") or endpoint.hostname not in (
        "localhost", "127.0.0.1", "::1",
    ):
        parser.error("Set KORGIS_BASE_URL to a loopback Korgis endpoint")
    collector = None
    if args.sd_server_port is not None:
        from mac_resource_probe import command, sample
        collector = mac_collector(args.sd_server_port, sample, command)
    run = args.run_dir.resolve()
    cases = read_cases(run)
    manifest = json.loads((run / "manifest.json").read_text())
    params = manifest["parameters"]
    plan = build_efficiency_plan(Path(__file__).resolve().parents[1], params["profile"])
    if params["seed"] != plan.seed or params["outputs_per_prompt"] != plan.outputs_per_prompt:
        parser.error("quality run differs from profile (preflight runs are not eligible)")
    keys = set(manifest["requested_models"]["model_keys"])
    models = {m.model_key: m for m in plan.models if m.model_key in keys}
    if set(models) != keys or any(
        params["model_generation"].get(k) != dict(m.generation)
        or params["benchmark_mapping"].get(k) != dict(m.benchmark_mapping)
        for k, m in models.items()
    ):
        parser.error("effective pipeline configuration differs")
    prompts = {p.prompt_id: p for p in plan.prompts}
    if set(params["prompt_ids"]) != set(prompts):
        parser.error("quality run prompt set differs from profile")
    jobs = []
    for case_id, records in sorted(cases.items()):
        prompt_id, sample = json.loads(case_id)
        if any(r["prompt"] != prompts[prompt_id].prompt for r in records):
            parser.error("quality prompt text differs")
        for r in records:
            if r["final_candidate"]:
                jobs.extend((case_id, r["pipeline_id"], repeat)
                            for repeat in range(args.repeats))
    rng = random.Random(plan.seed)
    rng.shuffle(jobs)
    if not jobs:
        parser.error("no pipeline trials")
    path = run / "independent_timings.jsonl"
    if path.exists():
        parser.error("timing file already exists; preserve or move it explicitly")
    # Keep trial runs out of the main result explorer. This is measured runner wall
    # time (manifest + provider init + inference + evidence), not controlled warm/cold.
    trial_dir = run / "timing_trials"
    header = {
        "type": "header", "version": 1, "evidence_hash": digest_json(cases),
        "scope": "independent_runner_wall_uncontrolled_residency",
        "platform": platform.platform(), "machine": platform.machine(),
        "repeats": args.repeats, "planned": len(jobs),
        "telemetry": "mac_sampled_rss" if collector else None,
    }
    started = time.monotonic()
    with path.open("x", buffering=1) as out:
        out.write(json.dumps(header) + "\n")
        for index, (case_id, key, repeat) in enumerate(jobs, 1):
            prompt_id, sample = json.loads(case_id)
            model = models[key]
            arms = (model.base_model, model) if model.base_model is not None else (model,)
            trial = replace(plan, models=arms, prompts=(prompts[prompt_id],),
                            seed=plan.seed + sample, outputs_per_prompt=1)
            sampler = TrialSampler(collector) if collector else None
            begin = time.monotonic()
            if sampler:
                sampler.start()
            error = None
            try:
                rows = execute_run_plan(
                    trial, output_dir=trial_dir, environ=os.environ,
                    provider_factory=efficiency_provider_factory,
                )
                valid = len(rows) == len(arms) and all(r["valid"] for r in rows)
                trial_id = rows[0]["run_id"] if rows else None
            except Exception as exc:
                valid, trial_id, error = False, None, type(exc).__name__
            end = time.monotonic()
            elapsed = (end - begin) * 1000
            samples = sampler.stop(begin, end) if sampler else []
            out.write(json.dumps({
                "type": "trial", "case": case_id, "pipeline_id": key,
                "repeat": repeat, "valid": valid, "wall_ms": elapsed,
                "trial_run_id": trial_id, "error": error,
                "peak_pipeline_memory_bytes": None, "energy_j": None,
                "resource_diagnostics": summarize_trial(samples) if sampler else None,
                "resource_samples": samples,
            }) + "\n")
            eta = (time.monotonic()-started)/index*(len(jobs)-index)
            print(f"{index}/{len(jobs)} {key} valid={valid} ETA {eta:.0f}s", flush=True)
        out.write(json.dumps({"type": "complete", "trials": len(jobs)}) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
