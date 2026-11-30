"""Aggregate comparable quality and independent timing evidence; fail closed."""
from __future__ import annotations

import json
import math
import statistics
from collections import defaultdict
from pathlib import Path
from typing import Any

from imagegen_bench.bradley_terry import fit_bradley_terry
from imagegen_bench.efficiency_evidence import digest_json, ingest_votes
from imagegen_bench.pareto import pareto_frontier
from imagegen_bench.quality_scoring import CRITERIA, preference_counts

SCOPE = "independent_runner_wall_uncontrolled_residency"


def timing_index(path: Path, evidence_hash: str) -> tuple[dict, dict]:
    if not path.exists():
        return {}, {}
    lines = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    if not lines or lines[0].get("type") != "header":
        raise ValueError("invalid timing header")
    header = lines[0]
    if header["evidence_hash"] != evidence_hash or header["scope"] != SCOPE:
        raise ValueError("timing evidence or scope mismatch")
    if (lines[-1].get("type") != "complete"
            or lines[-1]["trials"] != header["planned"]
            or len(lines) != header["planned"] + 2):
        return header, {}
    index: dict[tuple[str, str], list[dict]] = defaultdict(list)
    seen = set()
    for trial in lines[1:-1]:
        key = (trial["case"], trial["pipeline_id"], trial["repeat"])
        if trial["type"] != "trial" or key in seen:
            raise ValueError("duplicate or invalid timing trial")
        seen.add(key)
        index[key[:2]].append(trial)
    return header, dict(index)


def aggregate(
    cases: dict[str, list[dict[str, Any]]], schedule: dict[str, Any],
    submissions: list[dict[str, Any]], timing_path: Path, anchor: str,
) -> dict[str, Any]:
    by_criterion = ingest_votes(schedule, submissions)
    header, timings = timing_index(timing_path, digest_json(cases))
    finals = {r["pipeline_id"] for records in cases.values() for r in records
              if r["final_candidate"]}
    if anchor not in finals:
        raise ValueError("anchor is not a final pipeline")
    lookup = {(case, r["pipeline_id"]): r for case, records in cases.items() for r in records}
    report: dict[str, Any] = {
        "version": 1, "anchor": anchor, "timing_scope": header.get("scope"),
        "timing_platform": header.get("platform"), "cases": len(cases), "criteria": {},
        "limitations": [
            "Relative preference against fixed anchor, not absolute image quality.",
            "Case-cluster bootstrap; reviewer-level uncertainty not separately modeled.",
            "Timing is independent runner wall time with uncontrolled residency.",
            "Memory and energy unavailable; no cold/warm claims.",
        ],
    }
    for criterion in CRITERIA:
        observations = by_criterion.get(criterion, [])
        # Use the same quality case cohort for every arm. Keep failed attempts visible.
        evaluated: dict[str, set[str]] = defaultdict(set)
        for o in observations:
            if o["choice"] != "skip":
                evaluated[o["case"]].update((o["a"], o["b"]))
        cohort = {c for c, arms in evaluated.items() if finals <= arms}
        matched = [o for o in observations if o["case"] in cohort]
        quality = fit_bradley_terry(matched, anchor)
        points = []
        for key in sorted(finals):
            records = [lookup.get((c, key)) for c in cases]
            valid = sum(bool(r and r["valid"]) for r in records)
            reliability = valid / len(cases)
            per_case = []
            for c in sorted(cohort):
                trials = timings.get((c, key), [])
                if (len(trials) != header.get("repeats") or not trials
                        or {t["repeat"] for t in trials} != set(range(header["repeats"]))
                        or any(not t["valid"] or not isinstance(t["wall_ms"], (int, float))
                               or not math.isfinite(t["wall_ms"]) or t["wall_ms"] < 0
                               for t in trials)):
                    continue
                per_case.append(statistics.median(t["wall_ms"] for t in trials))
            q = quality["scores"].get(key, {})
            latency = statistics.median(per_case) if cohort and len(per_case) == len(cohort) else None
            reason = None
            if reliability < 0.9:
                reason = "quality-generation reliability below 90%"
            elif not q:
                reason = "insufficient matched blind preference evidence"
            elif latency is None:
                reason = "missing complete independent timings for matched cohort"
            example = next((r for r in records if r and r["valid"]), None)
            points.append({
                "pipeline_id": key, "quality": q.get("quality"), "quality_ci95": q.get("ci95"),
                "latency_ms": latency, "memory_bytes": None, "energy_j": None,
                "reliability": reliability, "valid_cases": valid, "timed_cases": len(per_case),
                "eligible": reason is None, "exclusion": reason,
                "example_artifact_id": example["artifact_id"] if example else None,
            })
        eligible = [p for p in points if p["eligible"]]
        frontier = pareto_frontier(eligible, {"quality": "max", "latency_ms": "min"})
        uplift: dict[tuple[str, str, int], list[str]] = defaultdict(list)
        for o in observations:
            a, b = lookup[(o["case"], o["a"])], lookup[(o["case"], o["b"])]
            if {a["treatment"], b["treatment"]} not in (
                {"kandinsky", "lanczos"}, {"kandinsky", "native"},
            ):
                continue
            if not a["source_sha256"] or a["source_sha256"] != b["source_sha256"]:
                continue
            sr = a if a["treatment"] == "kandinsky" else b
            other = b if sr is a else a
            if sr["generator"] != other["generator"]:
                continue
            if other["treatment"] == "native" and sr["native_size"] != 1024:
                continue
            choice = o["choice"]
            sr_side = "a" if sr is a else "b"
            outcome = choice if choice in ("tie", "skip") else (
                "win" if choice == sr_side else "loss"
            )
            uplift[(sr["category"], sr["generator"], sr["native_size"])].append(outcome)
        report["criteria"][criterion] = {
            "cohort_cases": len(cohort), "quality_model": quality, "points": points,
            "frontier": [p["pipeline_id"] for p in frontier],
            "uplift": [
                {"category": category, "generator": generator, "native_size": size,
                 **preference_counts(choices)}
                for (category, generator, size), choices in sorted(uplift.items())
            ],
        }
    return report
