"""Portable regression for the explicit recovery of old SDK connection failures."""
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
from openai import APIConnectionError, APITimeoutError

from model_capability_bench.inference_failures import record_technical_inference_failure
from model_capability_bench.providers.openai_json import _openai_inference_error
from model_capability_bench.runner.evidence import EvidenceStore


def write_jsonl(path: Path, records: list[dict]) -> None:
    path.write_text("".join(json.dumps(record) + "\n" for record in records))


def test_sdk_connection_and_timeout_are_technical():
    request = httpx.Request("POST", "http://127.0.0.1:8081/v1/chat/completions")
    for exc, kind in ((APIConnectionError(request=request), "transport"),
                      (APITimeoutError(request=request), "timeout")):
        error = _openai_inference_error(exc)
        assert error.kind == kind
        store = Mock()
        result = SimpleNamespace(error=error, metadata={})
        assert record_technical_inference_failure(result, store, "case", 1, metadata={})
        store.fail_case.assert_called_once()
    assert _openai_inference_error(RuntimeError("other provider error")).kind == "provider"


def test_resume_retries_only_proven_legacy_transport_and_keeps_attempts(tmp_path):
    connection = {"error_kind": "provider", "error_message": "APIConnectionError: Connection error.",
                  "valid": False, "raw_output": None, "normalized_output": None}
    invalid_answer = {**connection, "error_kind": "invalid_response",
                      "error_message": "Completion truncated at token/context limit"}
    success = {"valid": True, "error_kind": None, "raw_output": {"answer": 42}}
    ambiguous = {**connection, "error_message": "RuntimeError: provider error"}
    with_output = {**connection, "raw_output": {"answer": 0}}
    records = [
        ("disconnect", 1, connection),
        ("truncated", 1, invalid_answer),
        ("normal", 1, success),
        ("ambiguous", 1, ambiguous),
        ("with-output", 1, with_output),
        ("later-success", 1, connection),
        ("later-success", 2, success),
    ]
    state_rows = [
        {"case_id": cid, "attempt": attempt, "status": "completed", "metadata": {"valid": r["valid"]}}
        for cid, attempt, r in records
    ]
    raw_rows = [{"case_id": cid, "attempt": attempt, "record": r} for cid, attempt, r in records]
    write_jsonl(tmp_path / "state.jsonl", state_rows)
    write_jsonl(tmp_path / "raw.jsonl", raw_rows)
    store = EvidenceStore(tmp_path)
    for cid, _, _ in records:
        assert store.should_skip(cid, retry_failures=False)
        assert store.should_skip(cid, retry_failures=True) == (cid != "disconnect")
    before = (tmp_path / "raw.jsonl").read_bytes()
    attempt = store.begin_case("disconnect", identity={}, metadata={"run_id": "test"})
    assert attempt == 2
    store.complete_case("disconnect", attempt, metadata={"run_id": "test", "valid": True})
    assert (tmp_path / "raw.jsonl").read_bytes() == before
    assert EvidenceStore(tmp_path).should_skip("disconnect", retry_failures=True)
