import json
from pathlib import Path

import pytest

from model_capability_bench.analytics.skills import (
    _tails,
    build_skill_profiles,
    case_capability,
    load_oos_pairs,
    load_skill_taxonomy,
    oos_breakdown,
    validate_skill_taxonomy,
)

ROOT = Path(__file__).resolve().parents[1]
CASES = {
    case["sample_id"]: case
    for name in ("math", "qa", "structured", "intent", "oos", "coding")
    for half in ("advanced-v2", "advanced-v2x")
    for case in json.loads((ROOT / f"data/{half}-{name}.json").read_text())["cases"]
}
TAXONOMY = load_skill_taxonomy()


def test_taxonomy_tags_every_case_and_supports_quick_analysis():
    assert validate_skill_taxonomy(TAXONOMY, set(CASES)) == []
    for skill in TAXONOMY["skills"]:
        tagged = [c for c, s in TAXONOMY["cases"].items() if skill["id"] in s]
        quick = [c for c in tagged if CASES[c]["metadata"]["quick"]]
        assert len(tagged) >= 16 and len(quick) >= 3, skill["id"]  # Extended: at least 16 per skill
        # Cross-capability by design, except the routing skill shared by Intent and OOS.
        assert len({case_capability(c) for c in tagged}) >= 2, skill["id"]


def test_taxonomy_validation_rejects_bad_tags():
    bad = {**TAXONOMY, "cases": {**TAXONOMY["cases"], "adv2-math-01": ["nope", "nope"]},
           "twins": [{"id": "t", "cases": ["adv2-math-01", "adv2-math-02"]}]}
    errors = validate_skill_taxonomy(bad, set(CASES) | {"adv2-math-99"})
    assert any("1-3 distinct" in e for e in errors)
    assert any("unknown skill nope" in e for e in errors)
    assert any("span two capabilities" in e for e in errors)
    assert any("adv2-math-99 has no skill tags" in e for e in errors)


def test_invalid_taxonomy_file_is_refused(tmp_path):
    path = tmp_path / "skills.json"
    path.write_text(json.dumps({**TAXONOMY, "cases": {"adv2-math-01": []}}))
    with pytest.raises(ValueError, match="1-3 distinct"):
        load_skill_taxonomy(path)


def test_exact_tails():
    low, high = _tails(0, [0.5, 0.5])
    assert low == pytest.approx(0.25) and high == pytest.approx(1)
    low, high = _tails(2, [0.9, 0.9, 0.9])
    assert low == pytest.approx(1 - 0.9 ** 3) and high == pytest.approx(0.9 ** 3 + 3 * 0.9 ** 2 * 0.1)


def _profile(outcomes):
    payload = build_skill_profiles({"m": outcomes}, TAXONOMY, {"m": "Model M"})
    return payload, {row["skill"]: row for row in payload["profiles"][0]["skills"]}


def test_skill_weakness_is_flagged_across_capabilities():
    outcomes = {f"ds:{c}": int("abstention" not in s) for c, s in TAXONOMY["cases"].items()}
    payload, rows = _profile(outcomes)
    row = rows["abstention"]
    assert row["signal"] == "weak" and row["score"] == 0
    spread = len(row["failed_capabilities"])
    assert spread >= 3
    insight = next(i for i in payload["insights"] if i["skill"] == "abstention")
    assert insight["kind"] == "weak_skill" and insight["severity"] == "high"
    assert "Model M" in insight["text"] and f"span {spread} capabilities" in insight["text"]


def test_failing_a_whole_capability_is_not_a_skill_weakness():
    # Every math case fails, everything else passes: arithmetic and search are explained by the capability.
    outcomes = {c: int(case_capability(c) != "advanced-v2-mathematical-reasoning") for c in TAXONOMY["cases"]}
    payload, rows = _profile(outcomes)
    search = [c for c, s in TAXONOMY["cases"].items() if "combinatorial-search" in s]
    solved = sum(case_capability(c) != "advanced-v2-mathematical-reasoning" for c in search)
    assert rows["combinatorial-search"]["score"] == solved / len(search) < 0.5
    assert rows["exact-arithmetic"]["signal"] == "inconclusive"
    assert rows["combinatorial-search"]["signal"] == "inconclusive"
    assert not [i for i in payload["insights"] if i["kind"] == "weak_skill"]


def test_twin_gap_names_the_failed_format():
    outcomes = dict.fromkeys(TAXONOMY["cases"], 1)
    outcomes["adv2-struct-14"] = 0
    payload, _ = _profile(outcomes)
    twin = next(t for t in payload["profiles"][0]["twins"] if t["twin"] == "largest-remainder")
    assert twin["pattern"] == "second_only"
    gap = next(i for i in payload["insights"] if i["kind"] == "twin_gap")
    assert gap["cases"] == ["adv2-struct-14", "adv2-code-05"]


def test_oos_breakdown_exposes_never_out_of_scope_behind_a_chance_score():
    oos = load_oos_pairs()
    assert len(oos["pairs"]) == 16 and len(oos["out_of_scope"]) == 16
    assert all(sum(c in oos["out_of_scope"] for c in ids) == 1 for ids in oos["pairs"].values())
    other = set(oos["out_of_scope"])
    quick = {c: int(c not in other) for c in TAXONOMY["cases"]
             if case_capability(c) == "advanced-v2-oos-calibration" and CASES[c]["metadata"]["quick"]}
    row = oos_breakdown(quick, oos)
    assert (row["oos_detected"], row["oos_n"], row["in_scope_kept"], row["pairs_correct"], row["pairs_n"]) == (0, 4, 4, 0, 4)
    assert row["pattern"] == "never_oos"
    payload = build_skill_profiles({"m": quick}, TAXONOMY, {"m": "Model M"}, oos=oos)
    insight = next(i for i in payload["insights"] if i["kind"] == "oos_pattern")
    assert "never picks the out-of-scope label" in insight["text"] and "50%" in insight["text"]
    assert oos_breakdown(dict.fromkeys(quick, 1), oos)["pattern"] == "mixed"
    assert oos_breakdown({"adv2-math-01": 1}, oos) is None


def test_extended_cases_are_nested_and_twins_span_formats():
    extended = [c for c in CASES if int(c.rsplit("-", 1)[1]) > 16]
    assert len(extended) == 96 and len(CASES) == 192
    assert all(CASES[c]["metadata"]["extended"] and not CASES[c]["metadata"]["quick"] for c in extended)
    assert sum(CASES[c]["metadata"]["quick"] for c in CASES) == 48  # Quick is unchanged
    assert len(TAXONOMY["twins"]) == 12 and len({t["id"] for t in TAXONOMY["twins"]}) == 12
