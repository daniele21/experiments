"""Private, opt-in transcript and SSE reconstruction for local benchmark runs."""
from __future__ import annotations

import contextvars
import json
import os
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any

TRACE_FILE = "live_trace.jsonl"
_active: contextvars.ContextVar[Any] = contextvars.ContextVar("mcb_live_trace", default=None)


class LiveTrace:
    def __init__(self, path: Path, metadata: dict):
        self.path = path
        self.identity = {k: metadata.get(k) for k in
                         ("case_id", "attempt", "sample_id", "model_key", "capability_id")}

    def emit(self, kind: str, **fields: Any) -> None:
        row = {"kind": kind, "time": time.time(), **self.identity, **fields}
        data = (json.dumps(row, ensure_ascii=False, default=str) + "\n").encode()
        # Run evidence stays local; fail closed on a symlink and use owner-only permissions.
        fd = os.open(self.path, os.O_APPEND | os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)


@contextmanager
def trace_case(path: Path, metadata: dict):
    trace = LiveTrace(path / TRACE_FILE, metadata)
    token = _active.set(trace)
    try:
        yield trace
    finally:
        _active.reset(token)


def active_trace() -> LiveTrace | None:
    return _active.get()


def _dict(value: Any) -> dict:
    if isinstance(value, dict):
        return value
    return value.model_dump(exclude_none=True)


def collect_chat_stream(chunks, emit, model_id: str) -> dict:
    """Reassemble one real completion, preserving only reported token counts.

    A disconnect/missing terminal reason is a technical failure, not a scored
    answer. Content chunks are not tokens. The caller closes the transport.
    """
    content, reasoning = [], []
    finish = None
    usage = None
    timings = None
    header = {}
    count = 0
    started = time.perf_counter()
    for chunk in chunks:
        row = _dict(chunk)
        if row.get("error"):
            raise RuntimeError("Backend reported an SSE error")
        for key in ("id", "created", "model", "system_fingerprint"):
            if key in row and row[key] is not None:
                header[key] = row[key]
        for choice in row.get("choices") or []:
            if choice.get("index", 0) != 0:
                raise RuntimeError("Unexpected additional completion in stream")
            delta = choice.get("delta") or {}
            for key, channel, target in (
                ("reasoning_content", "reasoning", reasoning),
                ("content", "answer", content),
            ):
                part = delta.get(key)
                if isinstance(part, str) and part:
                    target.append(part)
                    count += 1
                    emit("delta", channel=channel, text=part)
            if choice.get("finish_reason") is not None:
                finish = choice["finish_reason"]
        if isinstance(row.get("timings"), dict):
            timings = row["timings"]
        if isinstance(row.get("usage"), dict) and row["usage"]:
            usage = row["usage"]
            emit("usage", usage=usage, timings=timings)
    if finish is None:
        raise RuntimeError("Incomplete SSE response: no terminal finish_reason")
    message = {"role": "assistant", "content": "".join(content)}
    if reasoning:
        message["reasoning_content"] = "".join(reasoning)
    emit("stream_end", finish_reason=finish, chunks=count, usage=usage,
         timings=timings, elapsed_seconds=time.perf_counter() - started)
    return {
        "id": header.get("id", "mcb-stream"),
        "created": header.get("created", int(time.time())),
        "model": header.get("model", model_id),
        "object": "chat.completion",
        "choices": [{"index": 0, "message": message, "finish_reason": finish}],
        "usage": usage,
        **({"system_fingerprint": header["system_fingerprint"]} if "system_fingerprint" in header else {}),
        **({"timings": timings} if timings is not None else {}),
    }
