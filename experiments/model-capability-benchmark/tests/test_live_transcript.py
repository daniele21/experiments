from __future__ import annotations

import io
import json
import stat
from types import SimpleNamespace

import pytest

from model_capability_bench.live_trace import TRACE_FILE, active_trace, collect_chat_stream, trace_case
from model_capability_bench.live_transcript import TranscriptFollower


def chunk(delta=None, finish=None, **extra):
    return {"id": "test", "created": 1, "model": "demo", "choices": [
        {"index": 0, "delta": delta or {}, "finish_reason": finish}
    ], **extra}


def test_stream_reconstructs_answer_and_reported_usage():
    events = []
    value = collect_chat_stream([
        chunk({"reasoning_content": "plan\n"}),
        chunk({"content": '{"code":'}),
        chunk({"content": '"def solve():\\n    return 3"}'}),
        chunk(finish="stop"),
        {"choices": [], "usage": {"prompt_tokens": 15, "completion_tokens": 9,
                                  "total_tokens": 24}},
    ], lambda kind, **fields: events.append((kind, fields)), "demo")
    choice = value["choices"][0]
    assert choice["message"]["reasoning_content"] == "plan\n"
    assert json.loads(choice["message"]["content"])["code"] == "def solve():\n    return 3"
    assert choice["finish_reason"] == "stop"
    assert value["usage"]["completion_tokens"] == 9
    assert events[-1][1]["chunks"] == 3


def test_stream_requires_finish_and_never_fabricates_tokens():
    with pytest.raises(RuntimeError, match="terminal finish_reason"):
        collect_chat_stream([chunk({"content": "partial"})], lambda *a, **k: None, "demo")
    with pytest.raises(RuntimeError, match="SSE error"):
        collect_chat_stream([{"error": "failed"}], lambda *a, **k: None, "demo")
    value = collect_chat_stream([chunk({"content": "a"}), chunk(finish="stop")],
                                lambda *a, **k: None, "demo")
    assert value["usage"] is None


def test_private_trace_readable_and_incremental(tmp_path):
    with trace_case(tmp_path, {"sample_id": "code-01", "case_id": "case", "attempt": 1}) as trace:
        assert active_trace() is trace
        trace.emit("request", messages=[{"role": "user", "content": '{"problem":"Implement solve"}'}],
                   parameters={"temperature": 1})
        trace.emit("delta", channel="reasoning", text="First, plan.\n")
        trace.emit("delta", channel="answer", text="def solve():\n    return 3\x1b")
        trace.emit("result", valid=True, latency_ms=10, normalized_output={"code": "def solve():\n    return 3"})
        trace.emit("evaluation", valid=True, metrics={"pass_at_1": 1, "passed_tests": 4, "total_tests": 4})
    assert active_trace() is None
    path = tmp_path / TRACE_FILE
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    output = io.StringIO()
    follower = TranscriptFollower(output)
    assert follower.poll(tmp_path)
    previous = output.getvalue()
    assert "REASONING" in previous and "RESPONSE" in previous
    assert "PYTHON CODE (formatted)" in previous
    assert "    return 3" in previous and "PASS | tests: 4/4" in previous
    assert "\x1b" not in previous
    assert follower.poll(tmp_path)
    assert output.getvalue() == previous
    with path.open("ab") as stream:
        stream.write(b'{"kind":"error","message":"incomplete')
    follower.poll(tmp_path)
    assert output.getvalue() == previous
    with path.open("ab") as stream:
        stream.write(b'"}\n')
    follower.poll(tmp_path)
    assert "incomplete" in output.getvalue()


def test_provider_live_mode_scores_assembled_completion_and_closes_stream(tmp_path):
    from benchmark_core import InferenceRequest
    from model_capability_bench.providers.openai_json import OpenAICompatibleJsonProvider

    class Stream(list):
        closed = False

        def close(self):
            self.closed = True

    stream = Stream([chunk({"reasoning_content": "think"}), chunk({"content": '{"label":"ok"}'}),
                     chunk(finish="stop"),
                     {"choices": [], "usage": {"prompt_tokens": 3, "completion_tokens": 5, "total_tokens": 8}}])
    calls = []

    def create(**kwargs):
        calls.append(kwargs)
        return stream

    provider = OpenAICompatibleJsonProvider.__new__(OpenAICompatibleJsonProvider)
    provider.resolved = SimpleNamespace(model=SimpleNamespace(metadata={}),
                                       provider=SimpleNamespace(options={}))
    provider.provider_id = "korgis"
    provider.model_id = "demo"
    provider.client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    with trace_case(tmp_path, {"case_id": "case", "attempt": 1}):
        result = provider.generate(InferenceRequest(
            request_id="r", input="choose", response_schema={"type": "object"},
        ))
    assert stream.closed and calls[0]["stream"] is True
    assert calls[0]["stream_options"] == {"include_usage": True}
    assert result.valid and result.normalized_output == {"label": "ok"}
    assert result.usage.output_tokens == 5
    assert result.raw_output.choices[0].message.reasoning_content == "think"
