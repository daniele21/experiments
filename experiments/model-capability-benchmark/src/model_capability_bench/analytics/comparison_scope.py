"""Fixed-profile, signature-aligned decision cohorts; legacy metrics stay immutable."""
from __future__ import annotations

from collections import defaultdict
from math import sqrt
from typing import Any

from .decision_summary import _load_case_evidence, build_decision_overview
from .diagnostics import SECONDARY, build_diagnostics, diagnostic_case, summarize_cases
from .pareto import build_frontier_payload
from .skills import build_skill_profiles, load_oos_pairs, load_skill_taxonomy

# Frozen against the published 468-case benchmark, not the most recently run profile.
CORE_COUNTS = {
    "structured-output": 60, "qa-abstention": 60, "mathematical-reasoning": 40,
    "intent-classification": 154, "oos-calibration": 154,
}
CORE_SIGNATURES = {
    "intent-classification": "sha256:benchmark:d6ab2ffb1f34c76d5dddef81996eb87dc7f2d20e82b7d6e34eff857d6c17bb72",
    "mathematical-reasoning": "sha256:benchmark:a5db4a5d2c68fabba1fda0494f04219381d92bf682959ba51aed96f18f3605d2",
    "structured-output": "sha256:benchmark:b8edb9ae85ac7482f2930cdbf8920bc573cea8dded0851e3351b0e05a8900d88",
    "qa-abstention": "sha256:benchmark:5ef83b758c4b66715eca88f843e6e438a1f602661374de3eac156fc10ef9f203",
    "oos-calibration": "sha256:benchmark:230c029eec827b8bb748e50afe4cc525fae176746626e1dc4cb43e9743332e65",
}
ADVANCED_COUNTS = {f"advanced-{cap}": 60 for cap in CORE_COUNTS}

ADVANCED_SIGNATURES = {
    "advanced-structured-output": "sha256:benchmark:44cffb6ed683e7bf5e9152b22daffa9b89e865fff72ccd94bb469f6c3877bf2b",
    "advanced-qa-abstention": "sha256:benchmark:9c92638f8031005c9176c86cabfcb890713bde294f7db853830b0cde1c0e4db2",
    "advanced-mathematical-reasoning": "sha256:benchmark:b8ab2a78ba44bbf00d72812149cf60ee479c4d95295a1c2b6430100cd63cf213",
    "advanced-intent-classification": "sha256:benchmark:ce16d6501df600e14ce3ee38b7a445b6600dc5d965c745756553ad36d78387e2",
    "advanced-oos-calibration": "sha256:benchmark:c7fd0b733f1431c9ba1595790b8bb03330693890fc3bdd447c24897cd173d5e6",
}

ADVANCED_V2_COUNTS = {f"advanced-v2-{cap}": 16 for cap in (*CORE_COUNTS, "coding")}
ADVANCED_V2_SIGNATURES = {
    "advanced-v2-structured-output": "sha256:benchmark:d3a9d2f47d61dfe6e2174c0f847e8be0be31c03cb8bde2b5f858f5ccd1e7e45b",
    "advanced-v2-qa-abstention": "sha256:benchmark:3598a8a82e18e482fe7e21d84116ebd3cf8f7e22e002430de2af9874f8fc837e",
    "advanced-v2-mathematical-reasoning": "sha256:benchmark:7964c3b926d4fa88b5b1ad6e7360d815aa6db8b533633fe609683b8b73aae4cc",
    "advanced-v2-intent-classification": "sha256:benchmark:c9b0a618eba544b6a833fe5ac80fbf63808fb0ef7a97de811125adc0b743f67e",
    "advanced-v2-oos-calibration": "sha256:benchmark:79273f86af4e1bd24b4b8a3684da99e71ddf8594d7134422dc22d4e219581964",
    "advanced-v2-coding": "sha256:benchmark:d36bb19fcd01d8f53f58d984de12f9eb8b1de0a1db77da5247a85df82eb4886c",
}
# Extended nests the 96 Advanced v2 cases (ids 01-16) with 16 more per capability (ids 17-32,
# advanced-v2x-* datasets). It has its own pinned signatures; the 96-case scope is unchanged.
ADVANCED_V2X_COUNTS = {cap: 32 for cap in ADVANCED_V2_COUNTS}
ADVANCED_V2X_SIGNATURES = {
    "advanced-v2-structured-output": "sha256:benchmark:553722c6083130bb8cc4da1dd69e3dd12ae74da3c6f91253365fec7a2583d026",
    "advanced-v2-qa-abstention": "sha256:benchmark:6f86fdef47b21c2a059b523488a61a5ef252eeb0bd080e46689ffff1c12c79a4",
    "advanced-v2-mathematical-reasoning": "sha256:benchmark:9eaf333ea5f67befea38a24a180aeedfafad9bcba68836a03b41724ff56a0930",
    "advanced-v2-intent-classification": "sha256:benchmark:a97f0446e1c6b628fa920e36a2ceb1fec641fe5e6af5ed82781559761d03352d",
    "advanced-v2-oos-calibration": "sha256:benchmark:a38ccc1db56e4c9ea53e46ce2aa50f64fe5c4929f31f501b83e3a517727632e5",
    "advanced-v2-coding": "sha256:benchmark:693da2a2e4312eb11d714bf6369a78f723e526dc3598e804836a2d7f3dcdef7d",
}
SCOPES = {
    "core": (CORE_COUNTS, CORE_SIGNATURES),
    "advanced": (ADVANCED_COUNTS, ADVANCED_SIGNATURES),
    "advanced-v2": (ADVANCED_V2_COUNTS, ADVANCED_V2_SIGNATURES),
    "advanced-v2-extended": (ADVANCED_V2X_COUNTS, ADVANCED_V2X_SIGNATURES),
}
V2_SCOPES = {"advanced-v2": 16, "advanced-v2-extended": 32}
V2_DATASETS = {
    "advanced-v2-structured-output": ("structured", "struct"),
    "advanced-v2-qa-abstention": ("qa", "qa"),
    "advanced-v2-mathematical-reasoning": ("math", "math"),
    "advanced-v2-intent-classification": ("intent", "intent"),
    "advanced-v2-oos-calibration": ("oos", "oos"),
    "advanced-v2-coding": ("coding", "code"),
}


def v2_expected_ids(cap: str, n: int) -> set[tuple[str, str]]:
    """Dataset-qualified sample ids of an Advanced v2 capability: 01-16 base, 17-32 extended."""
    dataset, prefix = V2_DATASETS[cap]
    return {(f"advanced-v2{'x' if i > 16 else ''}-{dataset}", f"adv2-{prefix}-{i:02d}") for i in range(1, n + 1)}


def wilson(success: int, n: int) -> list[float] | None:
    if n <= 0:
        return None
    p, z = success / n, 1.959963984540054
    midpoint = (p + z * z / (2 * n)) / (1 + z * z / n)
    margin = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return [max(0.0, midpoint - margin), min(1.0, midpoint + margin)]


def select_scope(current: list[dict], scope: str) -> tuple[dict, list[dict], list[dict]]:
    """One exact lineage per capability. Never substitute another profile or version."""
    if scope not in SCOPES:
        raise ValueError(f"Unknown comparison scope: {scope}")
    counts = SCOPES[scope][0]
    candidates = [row for row in current if row["capability_id"] in counts
                  and (scope not in V2_SCOPES or row["profile"] == scope)]
    canonical = dict(SCOPES[scope][1])

    grouped: dict[str, list[dict]] = defaultdict(list)
    for row in candidates:
        grouped[row["model_signature"]].append(row)
    aligned, coverage = [], []
    for model_signature, rows in sorted(grouped.items()):
        selected, issues = [], []
        for cap, expected in counts.items():
            matching = [r for r in rows if r["capability_id"] == cap
                        and r["profile"] == scope
                        and r["benchmark_signature"] == canonical.get(cap)]
            matching.sort(key=lambda r: (r.get("completed_at_utc") or "", r["run_id"]), reverse=True)
            if not matching:
                issues.append({"capability_id": cap, "reason": "missing_or_different_lineage"})
                continue
            row = matching[0]
            if (row["sample_count"] != expected or row.get("primary_value") is None
                or row.get("status", "COMPLETED") != "COMPLETED"):
                issues.append({"capability_id": cap, "reason": "incomplete_cases",
                               "observed": row["sample_count"], "expected": expected})
                continue
            if (row.get("generation_policy") or {}).get("mixed_generation"):
                issues.append({"capability_id": cap, "reason": "mixed_generation"})
                continue
            selected.append(row)
        aligned.extend(selected)
        coverage.append({"model_signature": model_signature, "model_key": rows[0]["model_key"],
                         **({key: rows[0][key] for key in ("source_model_signature", "source_run_id", "configuration_id",
                                                           "sampling_policy", "reasoning_budget")}
                            if rows[0].get("source_model_signature") else {}),
                         "eligible": not issues, "matched_capabilities": len(selected),
                         "expected_capabilities": len(counts), "issues": issues})
    return canonical, aligned, coverage


def build_comparison_scope(connection: Any, current: list[dict], scope: str) -> dict:
    counts = SCOPES[scope][0]
    canonical, aligned, coverage = select_scope(current, scope)
    cases, metrics = _load_case_evidence(connection, aligned)
    by_cell: dict[tuple, list[dict]] = defaultdict(list)
    for case in cases:
        by_cell[(case["run_id"], case["model_signature"], case["capability_id"])].append(case)
    index = {row["model_signature"]: row for row in coverage}
    binary_evidence = []
    diagnostic_cells = []
    exact_rows = []
    for row in aligned:
        cap = row["capability_id"]
        key = (row["run_id"], row["model_signature"], cap)
        evidence = by_cell[key]
        # An aggregate without complete case evidence is not comparison-grade.
        # Reject retries/duplicate sample identities rather than guessing which attempt was aggregated.
        identities = {(c["dataset_id"], c["sample_id"]) for c in evidence}
        if len(identities) != counts[cap] or len(evidence) != len(identities):
            info = index[row["model_signature"]]
            info["eligible"] = False
            info["issues"].append({"capability_id": cap, "reason": "incomplete_or_duplicate_evidence",
                                   "observed": len(identities), "expected": counts[cap]})
            continue
        if scope in V2_SCOPES:
            expected_ids = v2_expected_ids(cap, V2_SCOPES[scope])
            if identities != expected_ids or any(c.get("error_kind") not in (None, "", "invalid_response") for c in evidence):
                info = index[row["model_signature"]]
                info["eligible"] = False
                info["issues"].append({"capability_id": cap, "reason": "unverified_v2_evidence"})
                continue
        if row.get("source_model_signature") and (
            identities != row["expected_sample_ids"] or any(
                case.get("error_kind") not in (None, "", "invalid_response")
                for case in evidence
            )
        ):
            info = index[row["model_signature"]]
            info["eligible"] = False
            info["issues"].append({"capability_id": cap, "reason": "unverified_configuration_evidence"})
            continue
        metric = row.get("comparison_metric") or row["primary_metric"]
        outcomes = {}
        difficulty: dict[str, list[int]] = defaultdict(list)
        for case in evidence:
            value = metrics.get((case["run_id"], case["case_id"], int(case["attempt"]), metric))
            if value not in (0.0, 1.0):
                continue
            sample_key = f'{case["dataset_id"]}:{case["sample_id"]}'
            outcomes[sample_key] = int(value)
            difficulty[case.get("difficulty") or "unclassified"].append(int(value))
        if len(outcomes) != len(evidence) or (
            metric == row["primary_metric"]
            and abs(sum(outcomes.values()) / len(evidence) - float(row["primary_value"])) > 1e-8
        ):
            info = index[row["model_signature"]]
            info["eligible"] = False
            info["issues"].append({"capability_id": cap, "reason": "missing_or_inconsistent_metric_evidence"})
            continue
        exact_rows.append(row)
        diagnostic_cases = {
            f'{case["dataset_id"]}:{case["sample_id"]}': diagnostic_case(
                case, outcomes[f'{case["dataset_id"]}:{case["sample_id"]}'],
                {metric: metrics.get((case["run_id"], case["case_id"], int(case["attempt"]), metric))
                 for metric in SECONDARY})
            for case in evidence
        }
        diagnostic_cells.append({
            "model_signature": row["model_signature"], "capability_id": cap,
            "benchmark_signature": row["benchmark_signature"], "metric": metric,
            **({"run_id": row["run_id"]} if scope in V2_SCOPES else {}),
            **({"source_benchmark_signature": row["source_benchmark_signature"]}
               if row.get("source_benchmark_signature") else {}),
            "cases": diagnostic_cases, "summary": summarize_cases(list(diagnostic_cases.values())),
        })
        binary_evidence.append({
            "model_signature": row["model_signature"], "model_key": row["model_key"],
            "capability_id": cap, "benchmark_signature": row["benchmark_signature"],
            **({"source_benchmark_signature": row["source_benchmark_signature"]}
               if row.get("source_benchmark_signature") else {}),
            "metric": metric, "outcomes": outcomes, "ci95": wilson(sum(outcomes.values()), len(outcomes)),
            "metric_matches_primary": metric == row["primary_metric"],
            "difficulty": [{"difficulty": k, "n": len(v), "score": sum(v) / len(v),
                            "ci95": wilson(sum(v), len(v))} for k, v in sorted(difficulty.items())],
        })
    # Confirm identical case identities within a capability (even if a producer mislabels a signature).
    by_cap: dict[str, list[dict]] = defaultdict(list)
    for row in exact_rows:
        by_cap[row["capability_id"]].append(row)
    for cap, rows in by_cap.items():
        def sample_set(row, cap=cap):
            return frozenset((c["dataset_id"], c["sample_id"]) for c in
                             by_cell[(row["run_id"], row["model_signature"], cap)])
        if len({sample_set(row) for row in rows}) > 1:
            for row in rows:
                info = index[row["model_signature"]]
                info["eligible"] = False
                info["issues"].append({"capability_id": cap, "reason": "sample_identity_mismatch"})
    eligible = {row["model_signature"] for row in coverage if row["eligible"]}
    decision = build_decision_overview(connection, [r for r in exact_rows if r["model_signature"] in eligible])
    decision["quality_policy"] = {**decision["quality_policy"],
        "quality_policy_id": f"{scope}-aligned-quality-v1",
        "label": f"{scope.title()} · aligned complete cohort"}
    for row in decision["model_summaries"]:
        row["quality_policy_id"] = decision["quality_policy"]["quality_policy_id"]
    reviewed = any(r.get("source_model_signature") for r in aligned)
    decision["cohort_policy"] = {
        "policy_id": "advanced-aligned-workload-configurations-v1" if reviewed else "fixed-profile-exact-lineage-v1",
        "description": (
            "Identical pinned task, scoring and sample lineage; reviewed publisher configurations "
            "have distinct recorded sampling policies. Cross-policy trade-offs are observational."
            if reviewed else "Complete fixed-profile cells with exact lineage and matching sample identities."
        ),
        "benchmark_signatures": canonical,
    }
    return {"scope": scope, "profile": scope, "expected_cases": counts,
            "benchmark_signatures": canonical, "coverage": coverage, "decision": decision,
            "frontier": build_frontier_payload(decision["model_summaries"]),
            "binary_evidence": [r for r in binary_evidence if r["model_signature"] in eligible],
            "diagnostics": build_diagnostics([r for r in diagnostic_cells if r["model_signature"] in eligible]),
            **({"skills": _skill_payload(binary_evidence, eligible)} if scope in V2_SCOPES else {})}


def _skill_payload(binary_evidence: list[dict], eligible: set[str]) -> dict:
    """Cross-capability skill profile; only models with complete aligned evidence are profiled."""
    outcomes: dict[str, dict[str, int]] = defaultdict(dict)
    for row in binary_evidence:
        if row["model_signature"] in eligible and row.get("metric_matches_primary", True):
            outcomes[row["model_signature"]].update(row["outcomes"])
    return build_skill_profiles(dict(outcomes), load_skill_taxonomy(), oos=load_oos_pairs())
