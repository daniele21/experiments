"""Sweep Kandinsky creativity on exact cached native sources, never regenerate them."""
from __future__ import annotations

import argparse
import json
import os
from collections import defaultdict, deque
from dataclasses import replace
from pathlib import Path

from benchmark_core import ArtifactStore, ContentPart, InferenceRequest, MediaRef

from imagegen_bench.efficiency_evidence import digest_json, read_cases
from imagegen_bench.interpolation import efficiency_provider_factory
from imagegen_bench.pipelines import build_efficiency_plan

LEVELS = (0, 2, 4, 6, 8)


def choose_cases(cases: dict, size: int, limit: int) -> list:
    groups: dict[str, deque] = defaultdict(deque)
    for case, rows in sorted(cases.items()):
        sources = {r["generator"]: r for r in rows if r["valid"]
                   and r["treatment"] == "native" and r["native_size"] == size}
        if set(sources) == {"flux", "qwen"}:
            groups[rows[0]["category"]].append((case, sources))
    selected = []
    while len(selected) < limit and any(groups.values()):
        for category in sorted(groups):
            if groups[category] and len(selected) < limit:
                selected.append(groups[category].popleft())
    return selected


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--factor", type=int, choices=(1, 2, 4), default=2)
    parser.add_argument("--cases", type=int, default=8, choices=range(1, 25))
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--dry-run", action="store_true")
    modes.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    run = args.run_dir.resolve()
    cases = read_cases(run)
    params = json.loads((run / "manifest.json").read_text())["parameters"]
    plan = build_efficiency_plan(Path(__file__).resolve().parents[1], params["profile"])
    size = 1024 // args.factor
    models = {m.model_key.split("-")[1]: m for m in plan.models
              if m.provider_type == "kandinsky-imagesr"
              and m.benchmark_mapping["native_size"] == size
              and params["model_generation"].get(m.model_key) == dict(m.generation)
              and params["benchmark_mapping"].get(m.model_key) == dict(m.benchmark_mapping)}
    if set(models) != {"flux", "qwen"}:
        parser.error("both matching refiner configurations must exist in the source run")
    selected = choose_cases(cases, size, args.cases)
    if len(selected) != args.cases:
        parser.error(f"only {len(selected)} matched valid cases available")
    print(json.dumps({"factor": args.factor, "levels": LEVELS,
                      "cases": [c for c, _ in selected],
                      "sr_invocations": len(selected)*2*len(LEVELS)}, indent=2))
    if args.dry_run:
        return 0
    destination = run / f"creativity-x{args.factor}"
    destination.mkdir(exist_ok=False)
    total = len(selected)*2*len(LEVELS)
    with (destination / "manifest.json").open("x") as handle:
        json.dump({"version": 1, "source_run": run.name,
                   "evidence_hash": digest_json(cases), "factor": args.factor,
                   "levels": LEVELS, "cases": [c for c, _ in selected],
                   "sr_invocations": total, "seed_control": "not promised by SR"}, handle)
    done = 0
    with (destination / "sweep.jsonl").open("x", buffering=1) as out:
        for generator in ("flux", "qwen"):
            for level in LEVELS:
                model = replace(models[generator],
                                generation={**models[generator].generation, "creativity": level})
                provider = efficiency_provider_factory(
                    model, ArtifactStore(destination / generator / str(level)), os.environ,
                )
                for case, sources in selected:
                    source = sources[generator]
                    media = MediaRef(
                        media_id=source["artifact_id"], media_type="image",
                        location=str(run / source["artifact_path"]), mime_type="image/png",
                        sha256=source["artifact_sha256"], width=size, height=size,
                    )
                    prompt_id, sample = json.loads(case)
                    req = InferenceRequest(
                        request_id=f"sweep-{generator}-{prompt_id}-{sample}-c{level}",
                        content=(ContentPart(kind="image", media=media),),
                        task_metadata={"prompt": source["prompt"],
                                       "source_artifact_id": media.media_id},
                    )
                    result = provider.generate(req)
                    artifact = result.output_artifacts[0] if result.valid else None
                    out.write(json.dumps({
                        "case": case, "category": source["category"], "generator": generator,
                        "creativity": level, "factor": args.factor, "valid": result.valid,
                        "source_sha256": media.sha256, "source_artifact_id": media.media_id,
                        "artifact_path": str(Path(artifact.path).resolve().relative_to(destination))
                        if artifact else None,
                        "artifact_sha256": artifact.sha256 if artifact else None,
                        "latency_ms": result.latency_ms,
                        "error": result.error.message if result.error else None,
                    }) + "\n")
                    done += 1
                    print(f"{done}/{total} {generator} creativity={level} valid={result.valid}",
                          flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
