#!/usr/bin/env python3
"""Model-independent prompt-contract A/B campaign using the canonical MCB CLI.

All configs, evidence and paired reports remain in results/scratch.
A and B use identical models, profile, seeds, cases, schema and evaluators.
Only the two task instructions and their prompt identifiers/versions change.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from urllib.parse import urlparse

import yaml

ROOT = Path(__file__).resolve().parents[1]
CONFIGS = ("models.yaml", "tasks.yaml", "datasets.yaml", "profiles.yaml",
           "suite.yaml", "runner.yaml", "sweeps.yaml", "reporting.yaml",
           "pricing_snapshot.json")
MODELS = (
    "qwen4-35b-a3b-dwarfstar-q4",
    "qwen3.8-27b-ud-q4km",
    "qwen3.5-9b-q4km",
    "nemotron-nano-4b-q8",
    "qwen3.5-2b-q4km",
)
CAPABILITIES = ("qa-abstention", "mathematical-reasoning",
                "mathematical-reasoning-v2")
ADDITIONS = {
    "qa-abstention": (
        "When the answer is supported, set abstain to false and return only the "
        "minimal answer span or value that directly answers the question. "
        "Do not include surrounding sentences, explanations, or restatements."
    ),
    "mathematical-reasoning": (
        "For numeric answers, return the numeric value as a string in the unit "
        "requested by the question, without unit symbols, unit names, variable "
        "assignments, or additional text. For a requested percentage, return "
        "the percentage value without the percent sign (25% becomes \"25\"). "
        "Preserve the precision requested by the question."
    ),
}
PRIMARY = {"qa-abstention": "qa_correct",
           "mathematical-reasoning": "final_answer_accuracy",
           "mathematical-reasoning-v2": "final_answer_accuracy"}
COUNTS = {"core": dict(zip(CAPABILITIES, (60, 40, 40))),
          "smoke": dict.fromkeys(CAPABILITIES, 12)}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def revised_tasks(original):
    # Round-trip copy: no mutation of the baseline object.
    revised = yaml.safe_load(yaml.safe_dump(original))
    for task, addition in ADDITIONS.items():
        spec = revised["tasks"][task]
        if spec["prompt"]["version"] != "1":
            raise ValueError(f"{task}: unexpected baseline prompt version")
        spec["prompt"] = {"id": task + "-v2", "version": "2"}
        spec["options"]["instruction"] += " " + addition
    # Prove that stripping our intentional prompt edits restores the original.
    restored = yaml.safe_load(yaml.safe_dump(revised))
    for task in ADDITIONS:
        for key in ("prompt",):
            restored["tasks"][task][key] = original["tasks"][task][key]
        restored["tasks"][task]["options"]["instruction"] = (
            original["tasks"][task]["options"]["instruction"]
        )
    if restored != original:
        raise AssertionError("Unexpected change outside prompt identity/instruction")
    return revised


def config_snapshot(root, dest, variant):
    dest.mkdir(parents=True, exist_ok=True)
    for name in CONFIGS:
        source = root / name
        if not source.is_file():
            raise FileNotFoundError(source)
        content = source.read_bytes()
        if variant == "B" and name == "tasks.yaml":
            content = yaml.safe_dump(
                revised_tasks(yaml.safe_load(content)),
                sort_keys=False, allow_unicode=True,
            ).encode("utf-8")
        target = dest / name
        if target.exists() and target.read_bytes() != content:
            raise ValueError(f"Configuration drift: {target}; use a fresh campaign")
        if not target.exists():
            target.write_bytes(content)
    return {name: digest(dest / name) for name in CONFIGS}


def rows(path):
    with path.open(encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def read_arm(path, model, profile):
    manifest = json.loads((path / "run_manifest.json").read_text())
    run = manifest["run"]
    expected_count = sum(COUNTS[profile].values())
    if (run["completed_cases"] != expected_count or run["failed_cases"]
            or run["model_failures"] or run["planned_cases"] != expected_count):
        raise ValueError(f"Incomplete run: {path}")
    if manifest["suite"]["seed"] != 42 or manifest["suite"]["profile"] != profile:
        raise ValueError(f"Unexpected seed/profile: {path}")
    if [m["model_key"] for m in manifest["models"]] != [model]:
        raise ValueError(f"Unexpected model: {path}")
    if manifest["configuration"]["inference"] != {"max_output_tokens": 2048}:
        raise ValueError(f"Unexpected generation override: {path}")
    latest = {r["case_id"]: r for r in rows(path / "state.jsonl")}
    done = {(k, r["attempt"]) for k, r in latest.items() if r["status"] == "completed"}
    raw = {(r["case_id"], r["attempt"]): r for r in rows(path / "raw.jsonl")}
    evaluations = {(r["case_id"], r["attempt"]): r for r in rows(path / "evaluation.jsonl")}
    cases = {}
    for key in done:
        ev, rr = evaluations[key], raw[key]
        record = ev["record"]
        meta = ev["metadata"]
        cap = meta["capability_id"]
        case = (cap, meta["dataset_id"], record["sample_id"])
        if case in cases:
            raise ValueError(f"Duplicate sample: {case}")
        metrics = {m["name"]: m["value"] for m in record["metrics"]}
        value = metrics[PRIMARY[cap]]
        if value not in (0, 1):
            raise ValueError(f"Unexpected primary metric: {case}: {value}")
        cases[case] = {
            "expected": record["expected"], "prediction": record["prediction"],
            "correct": bool(value), "valid": record["valid"],
            "metrics": metrics,
            "latency_ms": rr["record"]["latency_ms"],
            "output_tokens": rr["record"].get("output_tokens"),
        }
    for cap, expected in COUNTS[profile].items():
        if sum(k[0] == cap for k in cases) != expected:
            raise ValueError(f"Unexpected case count: {cap}")
    return manifest, cases


def paired_report(a, b, model, profile):
    ma, ra = read_arm(a, model, profile)
    mb, rb = read_arm(b, model, profile)
    if ma["models"][0]["model_signature"] != mb["models"][0]["model_signature"]:
        raise ValueError("Model signature changed between arms")
    if ma["models"][0]["execution_signature"] != mb["models"][0]["execution_signature"]:
        raise ValueError("Execution signature changed between arms")
    if ra.keys() != rb.keys() or any(ra[k]["expected"] != rb[k]["expected"] for k in ra):
        raise ValueError("Sample selection or ground truth changed")
    changed = {k for k in CONFIGS
               if ma["config_checksums"].get(k) != mb["config_checksums"].get(k)}
    if changed != {"tasks.yaml"}:
        raise ValueError(f"Unexpected configuration delta: {changed}")
    sa = {c["capability_id"]: c["benchmark_signature"] for c in ma["capabilities"]}
    sb = {c["capability_id"]: c["benchmark_signature"] for c in mb["capabilities"]}
    if any(not sa.get(c) or not sb.get(c) or sa[c] == sb[c] for c in CAPABILITIES):
        raise ValueError("Prompt versions must produce distinct benchmark signatures")
    metrics = {}
    pairs = []
    for cap in CAPABILITIES:
        keys = sorted(k for k in ra if k[0] == cap)
        n = len(keys)
        ac = sum(ra[k]["correct"] for k in keys)
        bc = sum(rb[k]["correct"] for k in keys)
        metrics[cap] = {
            "n": n, "a_correct": ac, "b_correct": bc,
            "a_accuracy": ac / n, "b_accuracy": bc / n,
            "delta_pp": 100 * (bc - ac) / n,
            "fixed": sum(not ra[k]["correct"] and rb[k]["correct"] for k in keys),
            "regressed": sum(ra[k]["correct"] and not rb[k]["correct"] for k in keys),
            "a_invalid": sum(not ra[k]["valid"] for k in keys),
            "b_invalid": sum(not rb[k]["valid"] for k in keys),
            "a_benchmark_signature": sa[cap], "b_benchmark_signature": sb[cap],
        }
        for k in keys:
            pairs.append({"capability": k[0], "dataset": k[1], "sample_id": k[2],
                          "a": ra[k], "b": rb[k]})
    return {"model": model, "profile": profile, "metrics": metrics, "pairs": pairs}


def local_url(name, default):
    value = os.environ.get(name, default)
    url = urlparse(value)
    if (url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1")
            or url.username or url.password or url.query or url.fragment):
        raise ValueError(f"{name} must point to a local HTTP server")
    os.environ[name] = value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--campaign", required=True)
    parser.add_argument("--models", nargs="+", choices=MODELS, default=list(MODELS))
    parser.add_argument("--profile", choices=COUNTS, default="core")
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}", args.campaign):
        parser.error("Use a simple campaign identifier")
    models = list(dict.fromkeys(args.models))
    if args.execute and MODELS[0] in models and len(models) > 1:
        parser.error("Run DwarfStar and Korgis in separate stages to avoid memory contention")
    os.chdir(ROOT)
    # Use the canonical CLI's existing environment loader; do not copy .env.
    from model_capability_bench.cli import _load_env_file
    _load_env_file(ROOT)
    if MODELS[0] in models:
        local_url("DWARFSTAR_BASE_URL", "http://127.0.0.1:8080/v1")
    if any(m != MODELS[0] for m in models):
        local_url("KORGIS_BASE_URL", "http://127.0.0.1:1235/v1")
        os.environ.setdefault("KORGIS_CONTROL_TIMEOUT_SECONDS", "660")
    campaign = ROOT / "results/scratch" / args.campaign
    campaign.mkdir(parents=True, exist_ok=True)
    snapshots = {v: campaign / "config" / v for v in ("A", "B")}
    hashes = {v: config_snapshot(ROOT, snapshots[v], v) for v in snapshots}
    if {k for k in CONFIGS if hashes["A"][k] != hashes["B"][k]} != {"tasks.yaml"}:
        raise AssertionError("Only tasks.yaml may differ")
    from model_capability_bench.suite import load_capability_suite
    bundles = {v: load_capability_suite(p) for v, p in snapshots.items()}
    for bundle in bundles.values():
        bundle.plan_matrix(model_keys=models, capability_ids=CAPABILITIES)
    plan = {"campaign": args.campaign, "models": models, "profile": args.profile,
            "seed": 42, "max_output_tokens": 2048, "capabilities": CAPABILITIES,
            "cases_per_arm": sum(COUNTS[args.profile].values()),
            "inferences": len(models) * 2 * sum(COUNTS[args.profile].values()),
            "config_checksums": hashes}
    print(json.dumps(plan, indent=2), flush=True)
    print("OUTPUT_DIR=" + str(campaign), flush=True)
    if args.self_test:
        print("SELF_TEST_OK: both native registries load, all selected arms validate, only task prompts differ")
        return
    if not args.execute:
        return
    for model in models:
        output = campaign / args.profile / model
        output.mkdir(parents=True, exist_ok=True)
        for variant in ("A", "B"):
            dest = output / variant
            if dest.exists():
                # Never silently reuse an incomplete or old run.
                read_arm(dest, model, args.profile)
                continue
            command = [
                sys.executable, "-m", "model_capability_bench.cli",
                "--root", str(snapshots[variant]), "run",
                "--models", model, "--capabilities", ",".join(CAPABILITIES),
                "--profile", args.profile, "--seed", "42",
                "--max-output-tokens", "2048",
                "--run-group", args.campaign,
                "--run-id", f"{args.campaign}-{args.profile}-{model}-{variant}",
                "--output-dir", str(dest), "--cache-dir", str(ROOT / ".cache/datasets"),
                "--no-resume", "--max-consecutive-failures", "3", "--progress",
            ]
            print("RUN", model, variant, flush=True)
            subprocess.run(command, cwd=ROOT, check=True)
            read_arm(dest, model, args.profile)
        report = paired_report(output / "A", output / "B", model, args.profile)
        write_json(output / "paired-report.json", report)
        print(json.dumps({"model": model, "metrics": report["metrics"]}, indent=2), flush=True)
    reports = []
    for model in MODELS:
        path = campaign / args.profile / model / "paired-report.json"
        if path.is_file():
            report = json.loads(path.read_text())
            reports.append({k: v for k, v in report.items() if k != "pairs"})
    write_json(campaign / f"summary-{args.profile}.json", {"models": reports})
    print("CAMPAIGN_STAGE_COMPLETE", flush=True)


if __name__ == "__main__":
    main()
