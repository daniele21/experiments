#!/usr/bin/env python3
"""Qualify Muse's explicit strength=128 directive, not a reasoning-token cap.

Check the resident GGUF's real template and a clean completion. No inference
output, model path or exact token-budget claim is stored in qualification JSON.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError

from qualify_qwen_reasoning_budget import MAX_TOKENS, http_json, nonnegative_int

MODEL = "muse-glimmer-1.5-30b-q4k-lmstudio"
ARM = MODEL + "-thinking-medium-128"
ARTIFACT_SHA256 = "84af091514b304c0ca3aee7ab4dbb69e1ea83cc52e805ccb82e4a1b3c66b127c"
SYSTEM = "Check your arithmetic and return only the final integer."
PROMPT = "Calculate (17 * 23) + 19."
DIRECTIVES = re.compile(r"reasoning strength:\s*(\d+)\s*\.", re.I)


def card_sampling() -> tuple[dict, dict]:
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location(
        "model_card_sampling", root / "src/model_capability_bench/model_card_sampling.py"
    )
    if spec is None or spec.loader is None:
        raise RuntimeError("Cannot load reviewed model-card sampling")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.resolve_card_sampling(root, (ARM,))


def messages(strength: int | None = None) -> list[dict]:
    system = SYSTEM if strength is None else SYSTEM + f"\n\nReasoning strength: {strength}."
    return [{"role": "system", "content": system}, {"role": "user", "content": PROMPT}]


def validate_render(rendered: dict, expected: int) -> None:
    prompt = rendered.get("prompt")
    if (not isinstance(prompt, str) or SYSTEM not in prompt or PROMPT not in prompt
            or DIRECTIVES.findall(prompt) != [str(expected)]):
        raise ValueError(f"Native template did not render exactly one strength {expected}")


def validate_health(health: dict, via: str) -> tuple[int, str]:
    if (not health.get("ok") or health.get("model_key") != MODEL
            or health.get("backend") != "llama_server"
            or health.get("enable_thinking") is not True):
        raise ValueError("Start the exact Muse LM Studio GGUF thinking runtime")
    if health.get("inference_cache_max_entries") != 0:
        raise ValueError("Disable Korgis inference cache")
    controls = health.get("reasoning_controls") or {}
    if via == "korgis" and (128 not in controls.get("system_strength_values", [])
                            or controls.get("budget_supported") is not False):
        raise ValueError("Korgis does not advertise experimental strength 128 without a budget")
    native_port, model_id = health.get("llama_server_port"), health.get("model")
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
        raise ValueError("Unexpected Muse GGUF artifact digest")
    return native_port, model_id


def payload_for(via: str, model_id: str, settings: dict) -> dict:
    payload = {
        "model": model_id if via == "native" else MODEL,
        "messages": messages(128 if via == "native" else None),
        **settings, "seed": 42, "max_tokens": MAX_TOKENS, "stream": False,
    }
    if via == "korgis":
        payload.update(reasoning_strength=128, enable_thinking=True, show_thinking=True)
    return payload


def completion_evidence(body: dict) -> dict:
    choice = body["choices"][0]
    message = choice["message"]
    usage = body.get("usage") or {}
    reasoning = message.get("reasoning_content") or body.get("thinking") or ""
    final = body.get("final_answer") or message.get("content") or ""
    total = nonnegative_int(usage.get("completion_tokens"))
    exact = nonnegative_int((usage.get("completion_tokens_details") or {}).get("reasoning_tokens"))
    return {
        "finish_reason": choice.get("finish_reason"),
        "completion_tokens": total,
        "reasoning_tokens": exact,
        "reasoning_present": isinstance(reasoning, str) and bool(reasoning.strip()),
        "expected_answer": isinstance(final, str) and final.strip() == "410",
    }


def completion_qualified(point: dict) -> bool:
    exact, total = point["reasoning_tokens"], point["completion_tokens"]
    return bool(point["finish_reason"] == "stop" and point["expected_answer"]
                and point["reasoning_present"] and total is not None and total > 0
                and (exact is None or 0 < exact <= total))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=1235)
    parser.add_argument("--via", choices=("native", "korgis"), default="korgis")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("invalid port")
    settings, provenance = card_sampling()
    evidence = {**provenance, "model_key": ARM, "runtime_key": MODEL, "via": args.via,
                "reasoning_strength": 128, "reasoning_budget": None,
                "max_completion_tokens": MAX_TOKENS, "seed": 42,
                "template_checks": [], "status": "not_run"}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as file:
        try:
            print("Validating active Muse artifact and runtime", flush=True)
            health = http_json(args.port, "/health")
            native_port, model_id = validate_health(health, args.via)
            evidence["artifact_sha256"] = ARTIFACT_SHA256
            evidence["advertised_strength_values"] = (health.get("reasoning_controls") or {}).get("system_strength_values", [])
            for strength, expected in ((None, 512), (64, 64), (128, 128), (256, 256)):
                print("Checking resident chat template:", "default" if strength is None else strength, flush=True)
                rendered = http_json(native_port, "/apply-template", {"messages": messages(strength)})
                validate_render(rendered, expected)
                evidence["template_checks"].append({"requested_strength": strength, "rendered_strength": expected})
            current = http_json(args.port, "/health")
            if any(current.get(key) != health.get(key) for key in
                   ("model_key", "model_path", "llama_server_port", "enable_thinking", "reasoning_controls",
                    "inference_cache_max_entries")):
                raise ValueError("Active model changed during qualification")
            print(f"{args.via}: strength 128 completion (not a token cap)", flush=True)
            start = time.monotonic()
            result = http_json(native_port if args.via == "native" else args.port,
                               "/v1/chat/completions", payload_for(args.via, model_id, settings))
            point = completion_evidence(result)
            point["elapsed_seconds"] = round(time.monotonic() - start, 3)
            evidence["completion"] = point
            print(json.dumps(point), flush=True)
            evidence["status"] = "pass_conditioning" if completion_qualified(point) else "fail_or_inconclusive"
        except KeyboardInterrupt:
            evidence["status"] = "interrupted"
        except Exception as exc:
            evidence["status"] = "error"
            evidence["error_type"] = type(exc).__name__
            if isinstance(exc, HTTPError):
                evidence["http_status"] = exc.code
            # Retain bounded numerical evidence, not provider payloads or paths.
            print(f"Qualification failed: {type(exc).__name__}; see local runtime log", file=sys.stderr)
        finally:
            json.dump(evidence, file, indent=2)
            file.write("\n")
    print(f"Qualification ({args.via}): {evidence['status']}; {args.output}", flush=True)
    return 0 if evidence["status"] == "pass_conditioning" else 2


if __name__ == "__main__":
    sys.exit(main())
