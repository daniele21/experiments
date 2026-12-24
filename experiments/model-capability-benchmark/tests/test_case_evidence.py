from __future__ import annotations

import json
from pathlib import Path

from model_capability_bench.analytics.case_evidence import (
    REASONING_HEAD,
    REASONING_TAIL,
    case_record,
    clip,
    clip_reasoning,
    cohort_cells,
    collect_cases,
    response_parts,
)


def _raw(sample: str, *, content: str = '{"label": "a"}', reasoning: str | None = "think", attempt: int = 1,
         finish: str = "stop", model: str = "sha256:model:m", capability: str = "intent-classification",
         dataset: str = "banking77", run_id: str = "run-1", ts: str = "2026-01-01T00:00:00+00:00") -> dict:
    return {
        "case_id": "case-" + sample, "attempt": attempt, "timestamp_utc": ts,
        "metadata": {"model_signature": model, "capability_id": capability, "dataset_id": dataset, "sample_id": sample},
        "record": {
            "run_id": run_id, "valid": True, "error_kind": None, "error_message": None,
            "latency_ms": 120.0, "input_tokens": 10, "output_tokens": 5, "metadata": {"finish_reason": finish},
            "raw_output": {"choices": [{"finish_reason": finish, "message": {"content": content, "reasoning_content": reasoning}}]},
        },
    }


def _evaluation(sample: str, *, value: float = 0.0, attempt: int = 1, run_id: str = "run-1") -> dict:
    return {
        "case_id": "case-" + sample, "attempt": attempt,
        "record": {"run_id": run_id, "expected": "b", "prediction": "a", "valid": True,
                   "metrics": [{"name": "accuracy", "value": value, "primary": True}]},
    }


def _write_run(directory: Path, run_id: str, raws: list[dict], evaluations: list[dict]) -> Path:
    directory.mkdir(parents=True)
    (directory / "run_manifest.json").write_text(json.dumps({"run": {"run_id": run_id}}))
    (directory / "raw.jsonl").write_text("".join(json.dumps(r) + "\n" for r in raws))
    (directory / "evaluation.jsonl").write_text("".join(json.dumps(e) + "\n" for e in evaluations))
    return directory


def test_clip_keeps_short_text_and_marks_truncation() -> None:
    assert clip("abc", 10) == ("abc", 3)
    text, size = clip("x" * 20, 5)
    assert size == 20 and text.startswith("xxxxx") and "truncated" in text
    assert clip(None, 5) == (None, 0)


def test_reasoning_keeps_head_and_tail() -> None:
    long = "A" * REASONING_HEAD + "M" * 500 + "Z" * REASONING_TAIL
    text, size = clip_reasoning(long)
    assert size == len(long)
    assert text.startswith("A") and text.endswith("Z") and "500 characters omitted" in text


def test_response_parts_prefers_message_content_and_reasoning() -> None:
    parts = response_parts(_raw("s1")["record"])
    assert parts == {"content": '{"label": "a"}', "reasoning": "think", "finish_reason": "stop", "normalized": None}
    empty = _raw("s2", content="", reasoning=None)["record"]
    empty["raw_output"]["final_answer"] = "fallback"
    assert response_parts(empty)["content"] == "fallback"


def test_case_record_joins_response_and_verdict() -> None:
    record = case_record(_raw("s1", finish="length"), _evaluation("s1"))
    assert record["expected"] == "b" and record["prediction"] == "a"
    assert record["finish_reason"] == "length"
    assert record["metrics"] == [{"name": "accuracy", "value": 0.0, "primary": True}]
    assert record["output"] == '{"label": "a"}' and record["reasoning"] == "think"


def test_cohort_cells_reads_aligned_diagnostics() -> None:
    bundle = {"overview": {"comparison_scopes": {"core": {"profile": "core", "diagnostics": {"cells": [
        {"model_signature": "m", "capability_id": "c", "benchmark_signature": "b", "cases": {"d:s1": {}, "d:s2": {}}}]}}}}}
    [cell] = cohort_cells(bundle)
    assert cell["scope"] == "core" and cell["case_keys"] == {"d:s1", "d:s2"}


def test_collect_cases_keeps_latest_attempt_inside_the_cohort(tmp_path: Path) -> None:
    run = _write_run(tmp_path / "run-1", "run-1",
                     [_raw("s1", attempt=1), _raw("s1", attempt=2, content='{"label": "b"}'), _raw("s9")],
                     [_evaluation("s1", attempt=1), _evaluation("s1", attempt=2, value=1.0), _evaluation("s9")])
    cells = [{"scope": "core", "profile": "core", "model_signature": "sha256:model:m",
              "capability_id": "intent-classification", "benchmark_signature": "b", "case_keys": {"banking77:s1"}}]
    found = collect_cases([run], cells)
    cases = found[("sha256:model:m", "intent-classification")]
    assert list(cases) == ["banking77:s1"]  # s9 is outside the aligned cohort
    assert cases["banking77:s1"]["attempt"] == 2 and cases["banking77:s1"]["output"] == '{"label": "b"}'


def test_derived_configurations_read_only_their_source_run(tmp_path: Path) -> None:
    source = "sha256:model:m"
    budget = [_raw("s1", run_id="run-b", content='{"label": "budget"}')]
    plain = [_raw("s1", run_id="run-p", content='{"label": "plain"}')]
    runs = [_write_run(tmp_path / "run-b", "run-b", budget, [_evaluation("s1", run_id="run-b")]),
            _write_run(tmp_path / "run-p", "run-p", plain, [_evaluation("s1", run_id="run-p")])]
    base = {"profile": "core", "capability_id": "intent-classification", "benchmark_signature": "b",
            "case_keys": {"banking77:s1"}}
    cells = [{**base, "scope": "a", "model_signature": "sha256:configuration:x", "source_model_signature": source,
              "source_run_id": "run-b"},
             {**base, "scope": "b", "model_signature": source, "source_model_signature": source, "source_run_id": None}]
    found = collect_cases(runs, cells)
    assert found[("sha256:configuration:x", "intent-classification")]["banking77:s1"]["output"] == '{"label": "budget"}'
    assert found[(source, "intent-classification")]["banking77:s1"]["output"] == '{"label": "plain"}'
