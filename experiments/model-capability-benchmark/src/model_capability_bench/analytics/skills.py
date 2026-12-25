"""Cross-capability skill profiles for Advanced v2.

Skill tags are an analysis lens kept outside the case files, so tagging never changes prompts,
scoring or benchmark signatures and already recorded runs can be re-read with a newer taxonomy.
"""
from __future__ import annotations

import json
from collections import defaultdict
from math import sqrt
from pathlib import Path
from typing import Any

DATA = Path(__file__).resolve().parents[3] / "data"
DEFAULT_TAXONOMY = DATA / "advanced-v2-skills.json"
DEFAULT_OOS_DATASETS = tuple(p for p in (DATA / "advanced-v2-oos.json", DATA / "advanced-v2x-oos.json") if p.exists())
CAPABILITY_BY_PREFIX = {
    "struct": "advanced-v2-structured-output", "qa": "advanced-v2-qa-abstention",
    "math": "advanced-v2-mathematical-reasoning", "intent": "advanced-v2-intent-classification",
    "oos": "advanced-v2-oos-calibration", "code": "advanced-v2-coding",
}
MIN_CASES_FOR_SIGNAL = 4
ALPHA_ONE_SIDED = 0.025


def _wilson(success: int, n: int) -> list[float] | None:
    if n <= 0:
        return None
    p, z = success / n, 1.959963984540054
    midpoint = (p + z * z / (2 * n)) / (1 + z * z / n)
    margin = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return [max(0.0, midpoint - margin), min(1.0, midpoint + margin)]


def case_capability(sample_id: str) -> str | None:
    parts = sample_id.split("-")
    return CAPABILITY_BY_PREFIX.get(parts[1]) if len(parts) >= 3 and parts[0] == "adv2" else None


def load_skill_taxonomy(path: str | Path | None = None) -> dict[str, Any]:
    taxonomy = json.loads(Path(path or DEFAULT_TAXONOMY).read_text())
    errors = validate_skill_taxonomy(taxonomy)
    if errors:
        raise ValueError("Invalid skill taxonomy: " + "; ".join(errors))
    return taxonomy


def validate_skill_taxonomy(taxonomy: dict[str, Any], sample_ids: set[str] | None = None) -> list[str]:
    known = [s["id"] for s in taxonomy.get("skills", [])]
    errors = [f"duplicate skill {s}" for s in {s for s in known if known.count(s) > 1}]
    for case, skills in taxonomy.get("cases", {}).items():
        if not 1 <= len(skills) <= 3 or len(set(skills)) != len(skills):
            errors.append(f"{case} must carry 1-3 distinct skills")
        errors += [f"{case} uses unknown skill {s}" for s in skills if s not in known]
        if case_capability(case) is None:
            errors.append(f"{case} is not an Advanced v2 case id")
    used = {s for skills in taxonomy.get("cases", {}).values() for s in skills}
    errors += [f"skill {s} has no cases" for s in known if s not in used]
    for twin in taxonomy.get("twins", []):
        cases = twin.get("cases", [])
        if len(cases) != 2 or any(c not in taxonomy.get("cases", {}) for c in cases):
            errors.append(f"twin {twin.get('id')} must name two tagged cases")
        elif case_capability(cases[0]) == case_capability(cases[1]):
            errors.append(f"twin {twin.get('id')} must span two capabilities")
    if sample_ids is not None:
        tagged = set(taxonomy.get("cases", {}))
        errors += [f"case {c} has no skill tags" for c in sorted(sample_ids - tagged)]
        errors += [f"tagged case {c} is not in the benchmark" for c in sorted(tagged - sample_ids)]
    return errors


def load_oos_pairs(paths: tuple[Path, ...] = DEFAULT_OOS_DATASETS) -> dict[str, Any]:
    """Counterfactual OOS pairs (one in-scope and one out-of-scope request) from the dataset files."""
    pairs: dict[str, list[str]] = defaultdict(list)
    out_of_scope: set[str] = set()
    for path in paths:
        for case in json.loads(Path(path).read_text())["cases"]:
            pairs[case["metadata"]["pair_id"]].append(case["sample_id"])
            if case["expected"] == "other":
                out_of_scope.add(case["sample_id"])
    return {"pairs": dict(pairs), "out_of_scope": sorted(out_of_scope)}


def oos_breakdown(outcomes: dict[str, int], oos: dict[str, Any]) -> dict[str, Any] | None:
    """Detection vs over-rejection behind the OOS score; a pair counts only if both requests are right.

    Out-of-scope outcomes mean "picked the out-of-scope label"; in-scope outcomes mean "kept it in scope".
    """
    other = set(oos["out_of_scope"])
    detected = [outcomes[c] for c in outcomes if c in other]
    kept = [outcomes[c] for c in outcomes if c not in other and case_capability(c) == CAPABILITY_BY_PREFIX["oos"]]
    pairs = [all(outcomes[c] for c in ids) for ids in oos["pairs"].values() if all(c in outcomes for c in ids)]
    if not detected and not kept:
        return None
    rate = (lambda xs: sum(xs) / len(xs) if xs else None)
    recall, specificity = rate(detected), rate(kept)
    pattern = ("never_oos" if recall == 0 and (specificity or 0) >= 0.75 else
               "always_oos" if specificity == 0 and (recall or 0) >= 0.75 else "mixed")
    return {"oos_n": len(detected), "oos_detected": sum(detected), "oos_recall": recall,
            "in_scope_n": len(kept), "in_scope_kept": sum(kept), "in_scope_rate": specificity,
            "pairs_n": len(pairs), "pairs_correct": sum(pairs), "pair_accuracy": rate([int(x) for x in pairs]),
            "pattern": pattern}


def _sample_id(key: str) -> str:
    return key.rsplit(":", 1)[-1]


def _skill_row(skill: str, cases: list[tuple[str, int]], rest: list[int],
               expected: dict[str, float]) -> dict[str, Any]:
    n, correct = len(cases), sum(v for _, v in cases)
    by_cap: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for case, value in cases:
        cell = by_cap[case_capability(case) or "unknown"]
        cell[0] += value
        cell[1] += 1
    score = correct / n if n else None
    rest_score = sum(rest) / len(rest) if rest else None
    # Capability-adjusted comparison: each tagged case is compared with the same model's accuracy on the
    # untagged cases of its own capability, so "weak at arithmetic" is not just "weak at the math capability".
    paired = [(value, expected[case]) for case, value in cases if case in expected]
    n_adj = len(paired)
    observed_adj = sum(v for v, _ in paired)
    expected_adj = sum(p for _, p in paired)
    p_low, p_high = _tails(observed_adj, [p for _, p in paired])
    signal = "inconclusive"
    if n_adj >= MIN_CASES_FOR_SIGNAL:
        signal = "weak" if p_low < ALPHA_ONE_SIDED else "strong" if p_high < ALPHA_ONE_SIDED else "inconclusive"
    failed = sorted(case for case, value in cases if not value)
    return {
        "skill": skill, "n": n, "correct": correct, "score": score, "ci95": _wilson(correct, n),
        "rest_score": rest_score, "lift": None if score is None or rest_score is None else score - rest_score,
        "n_adjusted": n_adj,
        "expected_score": expected_adj / n_adj if n_adj else None,
        "adjusted_lift": (observed_adj - expected_adj) / n_adj if n_adj else None,
        "p_weak": p_low, "p_strong": p_high, "signal": signal,
        "by_capability": {cap: {"correct": c, "n": t} for cap, (c, t) in sorted(by_cap.items())},
        "failed_cases": failed,
        "failed_capabilities": sorted({case_capability(c) or "unknown" for c in failed}),
    }


def _expected_by_case(skill: str, outcomes: dict[str, int], tags: dict[str, list[str]]) -> dict[str, float]:
    """Laplace-smoothed accuracy on the untagged cases of each capability, for its tagged cases.

    Smoothing keeps a rate measured on a handful of cases from being treated as certain (4/4 -> 5/6).
    """
    untagged: dict[str, list[int]] = defaultdict(list)
    for case, value in outcomes.items():
        if skill not in tags[case]:
            untagged[case_capability(case) or "unknown"].append(value)
    return {case: (sum(untagged[cap]) + 1) / (len(untagged[cap]) + 2)
            for case in outcomes if skill in tags[case]
            if (cap := case_capability(case) or "unknown") in untagged and untagged[cap]}


def _tails(observed: int, probabilities: list[float]) -> tuple[float, float]:
    """Exact Poisson-binomial tails P(X <= observed) and P(X >= observed)."""
    dist = [1.0]
    for p in probabilities:
        dist = [(dist[k] if k < len(dist) else 0.0) * (1 - p) + (dist[k - 1] * p if k else 0.0)
                for k in range(len(dist) + 1)]
    return sum(dist[: observed + 1]), sum(dist[observed:])


def build_skill_profiles(outcomes_by_model: dict[str, dict[str, int]], taxonomy: dict[str, Any],
                         labels: dict[str, str] | None = None, oos: dict[str, Any] | None = None) -> dict[str, Any]:
    """Per-model skill scores, weak/strong signals, twin dissociations and plain-language insights.

    ``outcomes_by_model`` maps a model signature to binary outcomes keyed by sample id
    (``dataset:sample`` keys are accepted).
    """
    labels = labels or {}
    tags: dict[str, list[str]] = taxonomy["cases"]
    skill_meta = {s["id"]: s for s in taxonomy["skills"]}
    profiles, insights = [], []
    for model, raw in outcomes_by_model.items():
        outcomes = {_sample_id(k): int(v) for k, v in raw.items() if _sample_id(k) in tags}
        if not outcomes:
            continue
        rows = []
        for skill in skill_meta:
            cases = [(c, v) for c, v in sorted(outcomes.items()) if skill in tags[c]]
            if cases:
                rest = [v for c, v in outcomes.items() if skill not in tags[c]]
                rows.append(_skill_row(skill, cases, rest, _expected_by_case(skill, outcomes, tags)))
        twins = []
        for twin in taxonomy.get("twins", []):
            a, b = twin["cases"]
            if a in outcomes and b in outcomes:
                pattern = ("both" if outcomes[a] and outcomes[b] else "neither" if not (outcomes[a] or outcomes[b])
                           else "first_only" if outcomes[a] else "second_only")
                twins.append({"twin": twin["id"], "cases": [a, b], "outcomes": [outcomes[a], outcomes[b]],
                              "pattern": pattern})
        overall = sum(outcomes.values()) / len(outcomes)
        routing = oos_breakdown(outcomes, oos) if oos else None
        profiles.append({"model_signature": model, "n": len(outcomes), "overall": overall,
                         "skills": rows, "twins": twins, "oos": routing})
        insights += _model_insights(model, labels.get(model, model), rows, twins, skill_meta, taxonomy)
        if routing and routing["pattern"] != "mixed":
            never = routing["pattern"] == "never_oos"
            score = (routing["oos_detected"] + routing["in_scope_kept"]) / (routing["oos_n"] + routing["in_scope_n"])
            insights.append({
                "kind": "oos_pattern", "model_signature": model, "skill": "abstention", "severity": "high",
                "cases": [], "pattern": routing["pattern"],
                "text": f"{labels.get(model, model)}: "
                        + ("never picks the out-of-scope label" if never else "rejects almost every request as out of scope")
                        + f"; its {score * 100:.0f}% OOS score is the chance level of a balanced set "
                        f"({routing['pairs_correct']}/{routing['pairs_n']} pairs fully right).",
            })
    return {
        "taxonomy_id": taxonomy["taxonomy_id"], "taxonomy_version": taxonomy["version"],
        "min_cases_for_signal": MIN_CASES_FOR_SIGNAL,
        "signal_policy": ("capability-adjusted: tagged cases vs the same model's Laplace-smoothed accuracy on "
                          "untagged cases of the same capability; exact Poisson-binomial one-sided tail "
                          f"< {ALPHA_ONE_SIDED} with at least {MIN_CASES_FOR_SIGNAL} comparable cases"),
        "skills": [{**s, "n_cases": sum(s["id"] in v for v in tags.values()),
                    "capabilities": sorted({case_capability(c) for c, v in tags.items() if s["id"] in v})}
                   for s in taxonomy["skills"]],
        "case_skills": tags, "twins": taxonomy.get("twins", []),
        "profiles": profiles, "insights": insights,
    }


def _model_insights(model: str, label: str, rows: list[dict], twins: list[dict],
                    skill_meta: dict[str, dict], taxonomy: dict) -> list[dict[str, Any]]:
    out = []
    for row in sorted(rows, key=lambda r: r["adjusted_lift"] if r["adjusted_lift"] is not None else 0):
        if row["signal"] == "inconclusive":
            continue
        name = skill_meta[row["skill"]]["label"]
        pct = f'{row["score"] * 100:.0f}% ({row["correct"]}/{row["n"]})'
        expected = f'{row["expected_score"] * 100:.0f}%'
        compare = f"{pct} vs {expected} expected from its scores on the same capabilities"
        if row["signal"] == "weak":
            spread = len(row["failed_capabilities"])
            where = f"failures span {spread} capabilities" if spread > 1 else "failures sit in one capability"
            out.append({"kind": "weak_skill", "model_signature": model, "skill": row["skill"],
                        "severity": "high" if spread > 1 else "medium", "cases": row["failed_cases"],
                        "text": f"{label}: {name} is a weakness, {compare}; {where}."})
        else:
            out.append({"kind": "strong_skill", "model_signature": model, "skill": row["skill"],
                        "severity": "info", "cases": [],
                        "text": f"{label}: {name} is a strength, {compare}."})
    notes = {t["id"]: t.get("note", "") for t in taxonomy.get("twins", [])}
    for twin in twins:
        if twin["pattern"] in {"first_only", "second_only"}:
            ok, ko = twin["cases"] if twin["pattern"] == "first_only" else twin["cases"][::-1]
            out.append({"kind": "twin_gap", "model_signature": model, "skill": None, "severity": "medium",
                        "cases": [ko, ok],
                        "text": f"{label}: solves {ok} but fails its twin {ko} — same procedure, different format. "
                                f"{notes.get(twin['twin'], '')}".strip()})
    return out


def primary_metrics_from_tasks(tasks_yaml: str | Path) -> dict[str, str]:
    import yaml

    tasks = yaml.safe_load(Path(tasks_yaml).read_text())["tasks"]
    return {task_id: next(m["name"] for m in spec["metrics"] if m.get("primary"))
            for task_id, spec in tasks.items()}


def outcomes_from_run_dirs(run_dirs: list[Path], primary_by_task: dict[str, str]
                           ) -> tuple[dict[str, dict[str, int]], dict[str, str]]:
    """Latest-attempt primary outcomes per model from local run directories (no inference)."""
    latest: dict[tuple[str, str], dict] = {}
    for run_dir in run_dirs:
        with (Path(run_dir) / "evaluation.jsonl").open() as handle:
            for line in handle:
                row = json.loads(line)
                meta = row["metadata"]
                key = (meta["model_signature"], meta["sample_id"])
                if key not in latest or row["attempt"] >= latest[key]["attempt"]:
                    latest[key] = row
    outcomes: dict[str, dict[str, int]] = defaultdict(dict)
    labels: dict[str, str] = {}
    for (model, sample), row in latest.items():
        meta, record = row["metadata"], row["record"]
        labels[model] = meta.get("model_key") or model
        metric = primary_by_task.get(meta.get("task_id", ""))
        value = next((m["value"] for m in record.get("metrics", []) if m["name"] == metric), None)
        outcomes[model][sample] = int(bool(value)) if not record.get("error") else 0
    return dict(outcomes), labels


def render_skill_report(payload: dict[str, Any], labels: dict[str, str]) -> str:
    models = [p["model_signature"] for p in payload["profiles"]]
    names = {s["id"]: s["label"] for s in payload["skills"]}
    by_model = {p["model_signature"]: {r["skill"]: r for r in p["skills"]} for p in payload["profiles"]}
    width = 16
    lines = ["Skill".ljust(34) + "cases " + "".join(labels.get(m, m)[:width].rjust(width + 2) for m in models)]
    for skill in payload["skills"]:
        cells = []
        for m in models:
            row = by_model[m].get(skill["id"])
            mark = {"weak": " ▼", "strong": " ▲"}.get(row["signal"], "  ") if row else "  "
            cells.append((f'{row["score"] * 100:3.0f}% {row["correct"]:>2}/{row["n"]:<2}{mark}' if row else "—")
                         .rjust(width + 2))
        lines.append(names[skill["id"]][:33].ljust(34) + f'{skill["n_cases"]:>5} ' + "".join(cells))
    lines.append("Overall".ljust(40) + "".join(f'{p["overall"] * 100:3.0f}%'.rjust(width + 2)
                                            for p in payload["profiles"]))
    lines.append("▼/▲ = significantly below/above what the model's scores on the same capabilities predict "
                 "(capability-adjusted).")
    routing = [(p["model_signature"], p.get("oos")) for p in payload["profiles"] if p.get("oos")]
    if routing:
        lines += ["", "OOS behaviour".ljust(40) + "".join(labels.get(m, m)[:width].rjust(width + 2) for m, _ in routing)]
        for name, key, n in [("Out-of-scope detected", "oos_detected", "oos_n"),
                             ("In-scope kept in scope", "in_scope_kept", "in_scope_n"),
                             ("Pairs fully right", "pairs_correct", "pairs_n")]:
            lines.append(name.ljust(40) + "".join(f'{r[key]}/{r[n]}'.rjust(width + 2) for _, r in routing))
    if payload["insights"]:
        lines += ["", "Insights"] + [f'- {i["text"]}' for i in payload["insights"]]
    return "\n".join(lines)
