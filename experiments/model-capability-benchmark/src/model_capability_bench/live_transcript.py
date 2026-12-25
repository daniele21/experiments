"""Append-only, readable terminal transcript for private MCB live traces."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import TextIO

from .live_trace import TRACE_FILE


def safe(value) -> str:
    # Model text is untrusted: preserve layout but drop terminal control sequences.
    return "".join(c for c in str(value) if c in "\n\t" or c.isprintable())


def pretty(value) -> str:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return safe(value)
    return safe(json.dumps(value, ensure_ascii=False, indent=2, default=str))


class TranscriptFollower:
    def __init__(self, output: TextIO | None = None):
        self.output = output or sys.stdout
        self.offsets: dict[Path, int] = {}
        self.channel: str | None = None
        self.case = None
        self.waiting = False

    def write(self, text: str, *, end: str = "\n") -> None:
        self.output.write(text + end)
        self.output.flush()

    def feed(self, row: dict, run: str) -> None:
        kind = row.get("kind")
        identity = (run, row.get("case_id"), row.get("attempt"))
        if kind == "request":
            self.case, self.channel = identity, None
            self.write("\n" + "═" * 64)
            self.write(safe(f"{run} | {row.get('model_key')} | {row.get('sample_id')} "
                            f"| attempt {row.get('attempt')}"))
            for msg in row.get("messages", []):
                self.write("\n" + safe(msg.get("role", "message").upper()) + "\n" + "─" * 32)
                self.write(pretty(msg.get("content")))
            self.write("\nSAMPLING / REQUEST PARAMETERS\n" + "─" * 32)
            self.write(pretty(row.get("parameters", {})))
        elif kind == "delta":
            channel = row.get("channel")
            if self.case != identity or channel != self.channel:
                self.case, self.channel = identity, channel
                self.write("\n\n" + ("REASONING" if channel == "reasoning" else "RESPONSE") + "\n" + "─" * 32)
            self.write(safe(row.get("text", "")), end="")
        elif kind == "usage":
            # Usage may be absent until the final event. Never count chunks as tokens.
            usage = row.get("usage") or {}
            tokens = usage.get("completion_tokens")
            if tokens is not None:
                self.write(safe(f"\n[Backend reported {tokens} completion tokens]"))
                self.channel = None
        elif kind == "stream_end":
            self.channel = None
            usage = row.get("usage") or {}
            timings = row.get("timings") or {}
            output = usage.get("completion_tokens")
            speed = timings.get("predicted_per_second")
            self.write("\n\nGENERATION SUMMARY\n" + "─" * 32)
            self.write(safe(f"Finish: {row.get('finish_reason')} | prompt tokens: "
                            f"{usage.get('prompt_tokens', 'not reported')} | output tokens: "
                            f"{output if output is not None else 'not reported'}"))
            self.write(safe(f"Text fragments: {row.get('chunks')} | "
                            f"backend tok/s: {speed if speed is not None else 'not reported'} "
                            f"| stream elapsed: {row.get('elapsed_seconds', 0):.2f}s"))
        elif kind == "result":
            value = row.get("normalized_output")
            if isinstance(value, dict) and isinstance(value.get("code"), str):
                self.write("\nPYTHON CODE (formatted)\n" + "─" * 32)
                self.write(safe(value["code"]))
            elif isinstance(value, (dict, list)):
                self.write("\nPARSED RESPONSE\n" + "─" * 32)
                self.write(pretty(value))
            self.write(safe(f"Parsed: {'valid' if row.get('valid') else 'invalid'} "
                            f"| latency: {row.get('latency_ms', 0):.0f} ms"))
        elif kind == "evaluation":
            metrics = row.get("metrics") or {}
            self.write("\nEVALUATION\n" + "─" * 32)
            if "pass_at_1" in metrics:
                verdict = "PASS" if metrics["pass_at_1"] == 1 else "FAIL"
                self.write(safe(f"{verdict} | tests: {metrics.get('passed_tests', '?')}/"
                                f"{metrics.get('total_tests', '?')}"))
            self.write(pretty(metrics))
        elif kind == "error":
            self.write("\nERROR\n" + safe(row.get("message", "")))
            self.channel = None

    def poll(self, run: Path) -> bool:
        path = run / TRACE_FILE
        try:
            with path.open("rb") as stream:
                offset = self.offsets.get(path, 0)
                if path.stat().st_size < offset:
                    offset = 0
                stream.seek(offset)
                while line := stream.readline():
                    if not line.endswith(b"\n"):
                        break
                    offset = stream.tell()
                    try:
                        row = json.loads(line)
                    except (ValueError, UnicodeError):
                        self.write("\n! unreadable transcript entry")
                        continue
                    if isinstance(row, dict):
                        self.feed(row, run.name)
                self.offsets[path] = offset
            return True
        except FileNotFoundError:
            return False
