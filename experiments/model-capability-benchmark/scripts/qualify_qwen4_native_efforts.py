#!/usr/bin/env python3
"""Check exact guarded Native Static2 identity and the three model-card request arms.

This is a compatibility probe on the resident runtime, not a proof of token
control or a quality benchmark. Evidence contains counts, no prompts or answers.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import time

MODES = ("low", "high", "xhigh")
PREFIX = "qwen4-35b-a3b-native-static2-"
EXPECTED_SETTINGS = {
    "temperature": 1.0, "top_p": 0.95, "top_k": 20,
    "min_p": 0.0, "presence_penalty": 0.0,
}
MAX_TOKENS = 2048


def review_arm(mode: str, model, settings: dict) -> None:
    if (mode not in MODES or settings != EXPECTED_SETTINGS
            or model.effective_model_id != "qwen4-35b-a3b-reasoner"
            or model.model.metadata.get("native_profile") != "static2"
            or model.model.metadata.get("comparison_thinking") != mode
            or model.model.metadata.get("chat_controls") != {
                "think": True, "presence_penalty": 0, "reasoning_effort": mode}):
        raise ValueError("Unexpected native model-card arm")


def guarded_manifest(path: Path, *, allow_memory_warnings: bool = False) -> dict:
    manifest = json.loads(path.read_text())
    if manifest.get("status") != "running":
        raise ValueError("Use a live Native Static2 launcher")
    policy = manifest.get("memory_policy")
    if policy != "strict" and not (policy == "warning_override" and allow_memory_warnings):
        raise ValueError("Strict memory policy required unless MCB_NATIVE_ALLOW_MEMORY_WARNINGS=1")
    return manifest


def summarize_result(mode: str, result) -> dict:
    output = result.normalized_output
    usage = result.usage
    return {
        "requested_effort": mode,
        "recorded_effort": result.metadata.get("thinking_mode_requested"),
        "finish_reason": result.metadata.get("finish_reason"),
        "completion_tokens": usage.output_tokens,
        "reasoning_tokens": result.metadata.get("reasoning_tokens_reported"),
        "reasoning_present": result.metadata.get("reasoning_content_present"),
        "reasoning_budget_enforced": result.metadata.get("reasoning_budget_enforced"),
        "valid": result.valid,
        "expected_answer": isinstance(output, dict) and type(output.get("answer")) is int
                           and output == {"answer": 42},
        "latency_ms": result.latency_ms,
    }


def qualified(point: dict) -> bool:
    # Qwen may decide no thinking is necessary for a simple task. Do not
    # require a reasoning trace or an exact count, and never infer a cap.
    tokens = point["completion_tokens"]
    return bool(point["valid"] and point["expected_answer"] and point["finish_reason"] == "stop"
                and point["recorded_effort"] == point["requested_effort"]
                and point["reasoning_budget_enforced"] is False
                and type(tokens) is int and tokens > 0)


def main() -> int:
    from benchmark_core import GenerationConfig, InferenceRequest
    from model_capability_bench import load_capability_suite
    from model_capability_bench.model_card_sampling import resolve_card_sampling
    from model_capability_bench.providers.openai_json import OpenAICompatibleJsonProvider
    from model_capability_bench.runtimes.native_identity import native_execution_metadata

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    evidence = {"status": "not_run", "points": [], "max_completion_tokens": MAX_TOKENS,
                "seed": 42, "qualification": "native_effort_request_compatibility_not_token_cap"}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as file:
        try:
            url = os.environ["KORGIS_NATIVE_BASE_URL"].rstrip("/")
            manifest_path = Path(os.environ["KORGIS_NATIVE_MANIFEST"]).expanduser()
            allow_memory_warnings = os.environ.get("MCB_NATIVE_ALLOW_MEMORY_WARNINGS") == "1"
            print(f"Validating Native manifest: {manifest_path}", flush=True)
            first = guarded_manifest(manifest_path, allow_memory_warnings=allow_memory_warnings)
            evidence["memory_policy"] = first["memory_policy"]
            if first["memory_policy"] == "warning_override":
                print("Research memory-warning override: request qualification only; not memory-qualified",
                      flush=True)
            registry = load_capability_suite(root, suite_name="advanced").models
            identity = None
            for mode in MODES:
                print(f"Qualifying Native Static2 {mode} with model-card sampling", flush=True)
                key = PREFIX + mode
                model = registry.resolve(key)
                settings, provenance = resolve_card_sampling(root, (key,))
                review_arm(mode, model, settings)
                live = guarded_manifest(manifest_path, allow_memory_warnings=allow_memory_warnings)
                if (live.get("pid") != first.get("pid")
                        or live.get("memory_policy") != first.get("memory_policy")):
                    raise ValueError("Native server or memory policy changed during qualification")
                current = native_execution_metadata(model, os.environ)["runtime_config"]
                if identity is None:
                    identity = current
                    evidence["native_identity"] = current
                    evidence.update(provenance)
                elif identity != current:
                    raise ValueError("Native runtime identity changed during qualification")
                provider = OpenAICompatibleJsonProvider(model, base_url=url,
                                                        api_key="local", environ=os.environ)
                start = time.monotonic()
                result = provider.generate(InferenceRequest(
                    request_id=f"qwen4-native-qualification-{mode}",
                    system_prompt='Return exactly one JSON object with integer field "answer".',
                    input="Compute 6 multiplied by 7.",
                    generation=GenerationConfig(
                        temperature=settings["temperature"], max_output_tokens=MAX_TOKENS, seed=42,
                        extra={k: v for k, v in settings.items() if k != "temperature"},
                    ),
                ))
                point = summarize_result(mode, result)
                point["elapsed_seconds"] = round(time.monotonic() - start, 3)
                point["status"] = "pass" if qualified(point) else "fail_or_inconclusive"
                evidence["points"].append(point)
                print(json.dumps(point), flush=True)
                if not qualified(point):
                    break
            evidence["status"] = ("pass_conditioning" if len(evidence["points"]) == len(MODES)
                                  and all(p["status"] == "pass" for p in evidence["points"])
                                  else "fail_or_inconclusive")
        except KeyboardInterrupt:
            evidence["status"] = "interrupted"
        except Exception as exc:
            evidence["status"] = "error"
            evidence["error_type"] = type(exc).__name__
            print(f"Qualification failed: {type(exc).__name__}; check native manifest and local logs",
                  file=sys.stderr)
        finally:
            json.dump(evidence, file, indent=2)
            file.write("\n")
    print(f"Qualification: {evidence['status']}; {args.output}", flush=True)
    return 0 if evidence["status"] == "pass_conditioning" else 2


if __name__ == "__main__":
    sys.exit(main())
