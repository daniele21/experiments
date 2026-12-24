#!/usr/bin/env python3
"""Qualify Loyal's patched local llama-server or Korgis API budget.

Native success is not Korgis success. This bounded probe does not modify the
registry, artifacts or benchmark results, and stores only numerical evidence.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import time
from urllib.error import HTTPError

from qualify_qwen_reasoning_budget import (
    MAX_TOKENS, PROMPT, TOTAL_ALLOWANCE, classify, http_json, summarize,
)

MODEL = "loyal-6gb-thinking"
ARTIFACT_SHA256 = "fd6c4ab8bad7bd626b70c14fe139818b2501c54ced96130672afc01aed8ec079"
STRESS_PROMPT = (
    "Starting with x_0 = 17, compute the recurrence "
    "x_i = (73*x_(i-1) + 41 + i*i) mod 9973 "
    "for every i from 1 through 80. "
    "Calculate each step sequentially and verify the "
    "arithmetic without skipping intermediate steps. "
    "In the final answer output only the integer x_80, "
    "with no explanation."
)


def validate_health(health: dict, via: str) -> tuple[int, str]:
    if not health.get("ok") or health.get("backend") != "llama_server" or health.get("model_key") != MODEL:
        raise ValueError("Start the exact Loyal thinking profile via Korgis")
    if health.get("enable_thinking") is not True:
        raise ValueError("Thinking must be enabled")
    if health.get("inference_cache_max_entries") != 0:
        raise ValueError("Disable Korgis inference cache")
    if via == "korgis" and (health.get("reasoning_controls") or {}).get("budget_supported") is not True:
        raise ValueError("Korgis does not advertise a Loyal budget; qualify native first")
    native_port = health.get("llama_server_port")
    model_id = health.get("model")
    if type(native_port) is not int or not 1 <= native_port <= 65535 or not isinstance(model_id, str) or not model_id:
        raise ValueError("Missing native runtime identity")
    path = health.get("model_path")
    if not isinstance(path, str) or not path:
        raise ValueError("Missing active GGUF path")
    digest = hashlib.sha256()
    with Path(path).expanduser().open("rb") as source:
        for chunk in iter(lambda: source.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != ARTIFACT_SHA256:
        raise ValueError("Unexpected Loyal GGUF digest")
    return native_port, model_id


def card_sampling() -> tuple[dict, dict]:
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location(
        "model_card_sampling", root / "src/model_capability_bench/model_card_sampling.py"
    )
    if spec is None or spec.loader is None:
        raise RuntimeError("Cannot load model-card sampling catalog")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.resolve_card_sampling(root, (MODEL,))


def payload_for(via: str, model_id: str, settings: dict, budget: int | None, *, prompt: str | None = None) -> dict:
    payload = {
        "model": model_id if via == "native" else MODEL,
        "messages": [{"role": "user", "content": PROMPT if prompt is None else prompt}],
        **settings, "seed": 42, "max_tokens": MAX_TOKENS, "stream": False,
    }
    if via == "native":
        payload["chat_template_kwargs"] = {"enable_thinking": True}
        if budget is not None:
            payload["reasoning_budget_tokens"] = budget
    else:
        payload.update(enable_thinking=True, show_thinking=True)
        if budget is not None:
            payload["reasoning_budget"] = budget
    return payload


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=1235)
    parser.add_argument("--via", choices=("native", "korgis"), default="native")
    parser.add_argument("--budgets", default="64,128,256,512")
    parser.add_argument("--prompt-profile", choices=("standard", "recurrence"), default="standard",
                        help="Recurrence stresses larger budgets when the standard baseline stops early")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        budgets = [int(value) for value in args.budgets.split(",")]
    except ValueError:
        parser.error("budgets must be comma-separated integers")
    if not budgets or len(set(budgets)) != len(budgets) or any(b <= 0 or b >= MAX_TOKENS - TOTAL_ALLOWANCE for b in budgets):
        parser.error("budgets must be unique positive integers leaving room for the answer")
    if not 1 <= args.port <= 65535:
        parser.error("invalid port")

    settings, provenance = card_sampling()
    prompt = PROMPT if args.prompt_profile == "standard" else STRESS_PROMPT
    evidence = {**provenance, "model_key": MODEL, "via": args.via,
                "max_completion_tokens": MAX_TOKENS, "seed": 42,
                "prompt_profile": args.prompt_profile,
                "prompt_sha256": hashlib.sha256(prompt.encode()).hexdigest(),
                "points": [], "status": "not_run"}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as file:
        try:
            print("Validating active Loyal artifact and runtime", flush=True)
            health = http_json(args.port, "/health")
            native_port, model_id = validate_health(health, args.via)
            evidence["artifact_sha256"] = ARTIFACT_SHA256
            evidence["korgis_budget_advertised"] = (health.get("reasoning_controls") or {}).get("budget_supported") is True
            port = native_port if args.via == "native" else args.port
            baseline = None
            for budget in [None, *budgets]:
                # Recheck the resident runtime to avoid measuring a replacement model.
                current = http_json(args.port, "/health")
                if any(current.get(key) != health.get(key) for key in
                       ("model_key", "model_path", "llama_server_port", "enable_thinking")):
                    raise ValueError("Active model changed during qualification")
                print(f"{args.via}: " + ("uncapped control" if budget is None else f"budget {budget}"), flush=True)
                started = time.monotonic()
                result = http_json(port, "/v1/chat/completions", payload_for(args.via, model_id, settings, budget, prompt=prompt))
                point = summarize(result, budget)
                point["elapsed_seconds"] = round(time.monotonic() - started, 3)
                if budget is None:
                    baseline = point
                    evidence["baseline"] = point
                else:
                    status, reason = classify(baseline, point)
                    point.update(status=status, reason=reason)
                    evidence["points"].append(point)
                print(json.dumps(point), flush=True)
            statuses = [point["status"] for point in evidence["points"]]
            evidence["status"] = ("pass_measured" if all(s == "pass_measured" for s in statuses)
                                  else "pass_behavioral" if all(s.startswith("pass_") for s in statuses)
                                  else "fail_or_inconclusive")
        except KeyboardInterrupt:
            evidence["status"] = "interrupted"
        except Exception as exc:
            evidence["status"] = "error"
            evidence["error_type"] = type(exc).__name__
            if isinstance(exc, HTTPError):
                evidence["http_status"] = exc.code
            print(f"Qualification failed: {type(exc).__name__}; see local runtime log", file=sys.stderr)
        finally:
            json.dump(evidence, file, indent=2)
            file.write("\n")
    print(f"Qualification ({args.via}): {evidence['status']}; {args.output}", flush=True)
    return 0 if evidence["status"].startswith("pass_") else 2


if __name__ == "__main__":
    sys.exit(main())
