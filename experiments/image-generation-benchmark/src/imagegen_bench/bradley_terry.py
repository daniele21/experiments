"""Regularized Bradley–Terry with half-win ties and explicit coverage gates."""
from __future__ import annotations

import math
import random
from collections import defaultdict
from collections.abc import Sequence
from typing import Any


def fit_bradley_terry(
    observations: Sequence[dict[str, Any]], anchor: str, *,
    min_cases: int = 12, min_reviewers: int = 2, min_opponents: int = 2,
    bootstrap: int = 200, seed: int = 42,
) -> dict[str, Any]:
    """Estimate win probability against one fixed anchor, not absolute quality."""
    usable = [o for o in observations if o["choice"] in ("a", "b", "tie")]
    arms = sorted({o[k] for o in usable for k in ("a", "b")})
    cases = {o["case"] for o in usable}
    reviewers = {o["reviewer"] for o in usable}
    neighbors: dict[str, set[str]] = defaultdict(set)
    for o in usable:
        neighbors[o["a"]].add(o["b"])
        neighbors[o["b"]].add(o["a"])
    connected = {anchor}
    while True:
        expanded = connected | {n for a in connected for n in neighbors[a]}
        if expanded == connected:
            break
        connected = expanded
    coverage = {
        a: {"cases": len({o["case"] for o in usable if a in (o["a"], o["b"])}),
            "reviewers": len({o["reviewer"] for o in usable if a in (o["a"], o["b"])}),
            "opponents": len(neighbors[a])}
        for a in arms
    }
    eligible = (
        anchor in arms and connected == set(arms) and len(cases) >= min_cases
        and len(reviewers) >= min_reviewers
        and all(c["cases"] >= min_cases and c["reviewers"] >= min_reviewers
                and c["opponents"] >= min_opponents for c in coverage.values())
    )
    result: dict[str, Any] = {
        "anchor": anchor, "method": "regularized_bradley_terry_half_win_ties",
        "cases": len(cases), "reviewers": len(reviewers), "coverage": coverage,
        "eligible": False, "scores": {}, "bootstrap_success": 0,
    }
    if not eligible:
        result["reason"] = "insufficient or disconnected comparison coverage"
        return result

    def fit(rows: Sequence[dict[str, Any]]) -> dict[str, float] | None:
        # MM update with symmetric pseudo-comparisons to stabilize separation.
        wins = {a: 0.5 * (len(arms) - 1) for a in arms}
        pair_counts = {(a, b): 1.0 for i, a in enumerate(arms) for b in arms[i+1:]}
        for o in rows:
            a, b = o["a"], o["b"]
            pair_counts[tuple(sorted((a, b)))] += 1
            w = {"a": 1.0, "b": 0.0, "tie": 0.5}[o["choice"]]
            wins[a] += w
            wins[b] += 1 - w
        strength = dict.fromkeys(arms, 1.0)
        for _ in range(5000):
            denominator = dict.fromkeys(arms, 0.0)
            for (a, b), n in pair_counts.items():
                term = n / (strength[a] + strength[b])
                denominator[a] += term
                denominator[b] += term
            new = {a: wins[a] / denominator[a] for a in arms}
            norm = new[anchor]
            new = {a: v / norm for a, v in new.items()}
            if max(abs(math.log(new[a] / strength[a])) for a in arms) < 1e-8:
                return {a: v / (1 + v) for a, v in new.items()}
            strength = new
        return None

    estimate = fit(usable)
    if estimate is None:
        result["reason"] = "estimator did not converge"
        return result
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for o in usable:
        groups[o["case"]].append(o)
    # Cluster by prompt/sample case; reviewer uncertainty is not separately modeled.
    rng = random.Random(seed)
    keys = sorted(groups)
    draws: dict[str, list[float]] = defaultdict(list)
    for _ in range(bootstrap):
        selected = rng.choices(keys, k=len(keys))
        sample = fit([o for k in selected for o in groups[k]])
        if sample:
            for a, v in sample.items():
                draws[a].append(v)
    def interval(values: list[float]) -> list[float] | None:
        if len(values) < max(20, bootstrap * 0.8):
            return None
        values.sort()
        return [values[int((len(values)-1)*0.025)], values[int((len(values)-1)*0.975)]]
    result.update({
        "eligible": True, "bootstrap_success": len(draws[anchor]),
        "scores": {a: {"quality": v, "ci95": interval(draws[a])}
                   for a, v in estimate.items()},
    })
    return result
