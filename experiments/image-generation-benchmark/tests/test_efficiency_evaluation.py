from pathlib import Path

import pytest

from imagegen_bench.bradley_terry import fit_bradley_terry
from imagegen_bench.efficiency_evidence import ingest_votes
from imagegen_bench.executive import timing_index


def observations():
    return [
        {"a": a, "b": b, "choice": choice, "case": str(case), "reviewer": reviewer}
        for case in range(12)
        for reviewer in ("r1", "r2")
        for a, b, choice in [("best", "anchor", "a"), ("anchor", "low", "a"),
                             ("best", "low", "a")]
    ]


def test_preference_fit_and_intervals():
    result = fit_bradley_terry(observations(), "anchor", bootstrap=30)
    assert result["eligible"]
    scores = result["scores"]
    assert scores["best"]["quality"] > scores["anchor"]["quality"] > scores["low"]["quality"]
    assert scores["anchor"]["quality"] == 0.5
    assert scores["best"]["ci95"] is not None


def test_preference_coverage_gate():
    result = fit_bradley_terry(observations()[:6], "anchor", bootstrap=0)
    assert not result["eligible"]
    assert result["scores"] == {}


def test_vote_duplicate_and_hash_validation():
    schedule = {"schedule_hash": "h", "pairs": [
        {"pair_id": "p", "pipeline_a": "a", "pipeline_b": "b",
         "case_id": "c", "criteria": ["visual_quality"]},
    ]}
    submission = {"reviewer": "r", "schedule_hash": "h", "votes": [
        {"pair_id": "p", "criterion": "visual_quality", "choice": "tie"},
    ]}
    assert ingest_votes(schedule, [submission])["visual_quality"][0]["choice"] == "tie"
    with pytest.raises(ValueError, match="duplicate"):
        ingest_votes(schedule, [submission, submission])
    with pytest.raises(ValueError, match="hash"):
        ingest_votes(schedule, [{**submission, "schedule_hash": "other"}])


def test_incomplete_timing_is_not_eligible(tmp_path: Path):
    path = tmp_path / "timings.jsonl"
    path.write_text(
        '{"type":"header","evidence_hash":"h","planned":1,'
        '"scope":"independent_runner_wall_uncontrolled_residency"}\n'
    )
    header, index = timing_index(path, "h")
    assert header["planned"] == 1
    assert index == {}
    with pytest.raises(ValueError, match="mismatch"):
        timing_index(path, "other")
