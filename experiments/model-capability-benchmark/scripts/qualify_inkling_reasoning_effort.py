#!/usr/bin/env python3
"""Check the exact resident Inkling GGUF, rendered native efforts and Korgis replies.

The native template and request acceptance are qualification evidence, not
proof of a fixed token count or monotonic reasoning length.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import time

from qualify_qwen_reasoning_budget import http_json

MODEL = "inkling-2-mini-ud-q4km"
SHA256 = "78fcedcf93c5d1bfe83e225513b71392bb52259be0eaa5f8899c856a2e5834ae"
EFFORTS = {"low": 0.2, "medium": 0.7, "high": 0.9}
MESSAGES = [{"role": "user", "content": "Calculate (17 * 23) + 19. Return only the integer."}]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=1235)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    evidence = {"model": MODEL, "efforts": EFFORTS, "status": "not_run",
                "template_checks": [], "completions": []}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as file:
        try:
            health = http_json(args.port, "/health")
            controls = health.get("reasoning_controls") or {}
            if (not health.get("ok") or health.get("model_key") != MODEL
                    or health.get("backend") != "llama_server"
                    or health.get("enable_thinking") is not True
                    or health.get("inference_cache_max_entries") != 0
                    or not set(EFFORTS).issubset(controls.get("effort_levels", []))):
                raise ValueError("Start the exact Inkling Korgis overlay with cache disabled")
            native_port = health["llama_server_port"]
            if type(native_port) is not int or not 1 <= native_port <= 65535:
                raise ValueError("Missing native llama-server port")
            digest = hashlib.sha256()
            with Path(health["model_path"]).expanduser().open("rb") as source:
                for chunk in iter(lambda: source.read(8 * 1024 * 1024), b""):
                    digest.update(chunk)
            if digest.hexdigest() != SHA256:
                raise ValueError("Unexpected resident Inkling GGUF digest")
            evidence["artifact_sha256"] = SHA256
            for level, expected in [(None, 0.9), *EFFORTS.items()]:
                request = {"messages": MESSAGES}
                if level is not None:
                    request["chat_template_kwargs"] = {"reasoning_effort": level}
                rendered = http_json(native_port, "/apply-template", request)
                values = re.findall(r"Thinking effort level:\s*([0-9.]+)", rendered["prompt"])
                if len(values) != 1 or float(values[0]) != expected:
                    raise ValueError(f"Native template did not render expected effort: {level}")
                evidence["template_checks"].append({"level": level, "rendered": expected})
                print(f"Native template: {level or 'default'} = {expected}", flush=True)
            for level in EFFORTS:
                now = http_json(args.port, "/health")
                if any(now.get(key) != health.get(key) for key in
                       ("model_key", "model_path", "llama_server_port", "reasoning_controls",
                        "enable_thinking", "inference_cache_max_entries")):
                    raise ValueError("Resident runtime changed during qualification")
                start = time.monotonic()
                reply = http_json(args.port, "/v1/chat/completions", {
                    "model": MODEL, "messages": MESSAGES, "reasoning_effort": level,
                    "enable_thinking": True, "show_thinking": True, "temperature": 0.0,
                    "max_tokens": 2048, "seed": 42, "stream": False,
                })
                choice = reply["choices"][0]
                message = choice["message"]
                final = reply.get("final_answer") or message.get("content") or ""
                usage = reply.get("usage") or {}
                detail = usage.get("completion_tokens_details") or {}
                point = {"level": level, "finish_reason": choice.get("finish_reason"),
                         "completion_tokens": usage.get("completion_tokens"),
                         "reasoning_tokens": detail.get("reasoning_tokens"),
                         "expected_answer": isinstance(final, str) and final.strip() == "410",
                         "elapsed_seconds": round(time.monotonic() - start, 3)}
                evidence["completions"].append(point)
                print(json.dumps(point), flush=True)
                if point["finish_reason"] != "stop" or not point["expected_answer"]:
                    raise ValueError(f"No clean calibration answer at {level}")
            evidence["status"] = "pass_template_and_request"
        except KeyboardInterrupt:
            evidence["status"] = "interrupted"
        except Exception as exc:
            evidence["status"] = "error"
            evidence["error_type"] = type(exc).__name__
            print(f"Qualification failed: {exc}", file=sys.stderr)
        finally:
            json.dump(evidence, file, indent=2)
            file.write("\n")
    return 0 if evidence["status"] == "pass_template_and_request" else 2


if __name__ == "__main__":
    sys.exit(main())
