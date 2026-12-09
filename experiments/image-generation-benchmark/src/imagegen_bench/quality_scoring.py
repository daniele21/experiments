"""Deterministic sparse blind-pair scheduling and direct preference counts."""
from __future__ import annotations

import hashlib
import itertools
import random
from collections.abc import Mapping, Sequence
from typing import Any

CRITERIA = ("visual_quality", "prompt_adherence", "detail_quality", "artifact_control")


def build_schedule(
    cases: Mapping[str, Sequence[Mapping[str, Any]]], seed: int = 42,
) -> list[dict[str, Any]]:
    """Schedule only final valid artifacts; include same-source and native anchors."""
    rng = random.Random(seed)
    schedule = []
    for case_id, rows in sorted(cases.items()):
        valid = sorted(
            (r for r in rows if r.get("valid") and r.get("artifact_id")
             and r.get("final_candidate") and r.get("actual_size") == [1024, 1024]),
            key=lambda r: r["pipeline_id"],
        )
        keys = [r["pipeline_id"] for r in valid]
        if len(set(keys)) != len(keys):
            raise ValueError(f"duplicate pipeline in {case_id}")
        edges = set()
        for i, j in itertools.combinations(range(len(valid)), 2):
            a, b = valid[i], valid[j]
            same_source = a.get("source_sha256") and a["source_sha256"] == b.get("source_sha256")
            same_gen = a.get("generator") and a["generator"] == b.get("generator")
            anchor = a.get("treatment") == "native" or b.get("treatment") == "native"
            if same_source or (same_gen and anchor):
                edges.add((i, j))
        # A seeded ring guarantees graph connectivity within each valid case.
        ring = list(range(len(valid)))
        rng.shuffle(ring)
        for i, j in zip(ring, ring[1:] + ring[:1]):
            if i != j:
                edges.add(tuple(sorted((i, j))))
        for i, j in sorted(edges):
            if rng.randrange(2):
                i, j = j, i
            a, b = valid[i], valid[j]
            pair_id = hashlib.sha256(
                repr((case_id, sorted([a["pipeline_id"], b["pipeline_id"]]))).encode()
            ).hexdigest()[:24]
            schedule.append({
                "pair_id": pair_id, "case_id": case_id,
                "a": a["artifact_id"], "b": b["artifact_id"],
                "pipeline_a": a["pipeline_id"], "pipeline_b": b["pipeline_id"],
                "criteria": list(CRITERIA),
            })
    return schedule


def preference_counts(choices: Sequence[str]) -> dict[str, Any]:
    if any(v not in ("win", "loss", "tie", "skip") for v in choices):
        raise ValueError("invalid preference choice")
    wins, losses, ties = (choices.count(v) for v in ("win", "loss", "tie"))
    n = wins + losses + ties
    return {
        "wins": wins, "losses": losses, "ties": ties, "n": n,
        "preference": (wins + 0.5 * ties) / n if n else None,
    }
