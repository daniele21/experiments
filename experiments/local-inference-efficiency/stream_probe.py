"""Bounded single-request streaming diagnostic for an already qualified local endpoint."""
from __future__ import annotations

import argparse
import datetime as dt
import http.client
import json
import math
from pathlib import Path
import platform
import time
import uuid

import lab

ROOT = Path(__file__).resolve().parent
PROMPT = "List ten practical benefits of running a language model locally. Use short sentences."
MAX_OUTPUT = 128
MAX_LINE = 1024 * 1024
MAX_BYTES = 4 * MAX_LINE
TIMEOUT = 60.0


def memory():
    if platform.system() == "Darwin":
        data = lab.memory()
        return {**data, "available_bytes": None, "total_bytes": None,
                "safe": data["native_pressure"] == 1 and data["swap_bytes"] is not None}
    if platform.system() != "Linux":
        return {"safe": False, "swap_bytes": None}
    try:
        values = {}
        for line in Path("/proc/meminfo").read_text().splitlines():
            key, _, raw = line.partition(":")
            fields = raw.split()
            if key in {"MemTotal", "MemAvailable", "SwapTotal", "SwapFree"}:
                if len(fields) != 2 or fields[1] != "kB":
                    raise ValueError("Invalid unit")
                values[key] = int(fields[0]) * 1024
        total, available = values["MemTotal"], values["MemAvailable"]
        swap_total, swap_free = values["SwapTotal"], values["SwapFree"]
        if not (0 <= available <= total and total > 0 and 0 <= swap_free <= swap_total):
            raise ValueError("Invalid memory counters")
        # A conservative diagnostic stop, not the serving runtime's admission policy.
        return {"total_bytes": total, "available_bytes": available,
                "swap_bytes": swap_total - swap_free,
                "safe": available > max(4 * 1024**3, total * 0.20)}
    except (OSError, ValueError, KeyError):
        return {"safe": False, "swap_bytes": None}


def _guard(before):
    current = memory()
    if (not current["safe"] or current["swap_bytes"] is None
            or current["swap_bytes"] > before["swap_bytes"]):
        raise RuntimeError("Host headroom or swap guard refused")
    return current


def _count(value):
    return value if type(value) is int and value >= 0 else None


def consume(response, *, start, clock=time.monotonic, guard=lambda: None,
            set_timeout=lambda seconds: None, deadline=TIMEOUT):
    """SSE event accounting. No output text or thinking trace is retained."""
    first = first_reasoning = None
    usage = None
    received = 0
    terminated = False
    last_guard = start
    while True:
        now = clock()
        remaining = deadline - (now - start)
        if remaining <= 0:
            raise TimeoutError("Diagnostic wall budget exhausted")
        set_timeout(min(5.0, remaining))
        if now - last_guard >= 0.5:
            guard()
            last_guard = now
        raw = response.readline(MAX_LINE + 1)
        if not raw:
            break
        received += len(raw)
        if len(raw) > MAX_LINE or received > MAX_BYTES:
            raise ValueError("SSE exceeds bounded size")
        if not raw.startswith(b"data:"):
            continue
        data = raw[5:].strip()
        if data == b"[DONE]":
            terminated = True
            break
        chunk = json.loads(data)
        if not isinstance(chunk, dict) or "error" in chunk:
            raise ValueError("Invalid SSE event")
        for choice in chunk.get("choices", []):
            delta = choice.get("delta") or {}
            t = clock() - start
            if first is None and isinstance(delta.get("content"), str) and delta["content"]:
                first = t
            reasoning = delta.get("reasoning_content") or delta.get("reasoning")
            if first_reasoning is None and isinstance(reasoning, str) and reasoning:
                first_reasoning = t
        if isinstance(chunk.get("usage"), dict):
            usage = chunk["usage"]
    guard()
    if not terminated:
        raise ValueError("SSE missing terminal marker")
    elapsed = clock() - start
    usage = usage or {}
    completion = _count(usage.get("completion_tokens"))
    return {"first_content_s": first, "first_reasoning_s": first_reasoning,
            "elapsed_s": elapsed, "prompt_tokens": _count(usage.get("prompt_tokens")),
            "completion_tokens": completion,
            "completion_tokens_per_elapsed_second": completion / elapsed
                if completion is not None and elapsed > 0 else None,
            "native_prefill_tps": None, "native_decode_tps": None,
            "ttft_token_s": None, "peak_unified_memory_bytes": None,
            "joules_per_token": None}


def run(endpoint, model, confirm):
    address = lab.endpoint(endpoint)
    if not confirm:
        raise ValueError("Confirm independently qualified idle runtime and exclusive host use")
    before = memory()
    report = {"schema": "cross-hardware-efficiency/v1", "run_id": uuid.uuid4().hex,
              "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
              "scope": "single_request_http_sse_diagnostic", "status": "blocked",
              "identity_verified": False, "comparable": False,
              "host": {"system": platform.system(), "machine": platform.machine()},
              "memory_before": before, "metrics": {}, "max_output_tokens": MAX_OUTPUT}
    conn = None
    try:
        if not before["safe"] or before["swap_bytes"] is None:
            report["reason"] = "Host memory guard refused"
            return report
        listing = lab.request(address, "GET", "/v1/models")
        if not any(isinstance(m, dict) and m.get("id") == model for m in listing.get("data", [])):
            report["reason"] = "Requested served model missing"
            return report
        _guard(before)
        conn = http.client.HTTPConnection(*address, timeout=5)
        body = {"model": model, "messages": [{"role": "user", "content": PROMPT}],
                "max_tokens": MAX_OUTPUT, "temperature": 0, "stream": True,
                "stream_options": {"include_usage": True}}
        started = time.monotonic()
        conn.request("POST", "/v1/chat/completions", body=json.dumps(body),
                     headers={"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200 or response.headers.get_content_type() != "text/event-stream":
            raise ValueError("Expected HTTP 200 SSE")
        # http.client may detach its socket when the response is connection-close.
        # The response's underlying socket is then still subject to its initial timeout.
        def set_timeout(seconds):
            if conn.sock is not None:
                conn.sock.settimeout(seconds)
        report["metrics"] = consume(response, start=started, guard=lambda: _guard(before),
                                    set_timeout=set_timeout)
        report["status"] = "observed"
    except (OSError, ValueError, RuntimeError, TypeError, AttributeError, http.client.HTTPException):
        report["status"] = "failed"
        report["reason"] = "Request, timeout or guard failure; verify endpoint idle before retry"
    finally:
        if conn is not None:
            conn.close()
        report["memory_after"] = memory()
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--endpoint", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--confirm-qualified-exclusive-runtime", action="store_true", required=True)
    args = parser.parse_args()
    report = run(args.endpoint, args.model, args.confirm_qualified_exclusive_runtime)
    out = ROOT / "results/cross-hardware"
    out.mkdir(parents=True, exist_ok=True)
    path = out / (report["run_id"] + ".json")
    with path.open("x") as handle:
        json.dump(report, handle, indent=2, allow_nan=False)
    print(path)
    return 0 if report["status"] == "observed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
