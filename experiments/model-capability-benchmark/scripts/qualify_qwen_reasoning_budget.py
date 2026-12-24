#!/usr/bin/env python3
"""Bounded real-model probe for the experimental Qwen reasoning-budget overlay.

The provider's reasoning-token count, when available, is measured evidence.
Otherwise completion tokens bound the combined reasoning/answer/markers; they
are never relabelled as reasoning tokens. A failed/inconclusive probe exits 2.
No inference output or local artifact path is written to the evidence file.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import time
from typing import Any
from urllib.request import Request, urlopen

MODEL = "qwen3.8-27b-ud-q4km-thinking"
EXPECTED_SHA256 = "322e194ff79741c7baa497c240f677f54b201b0efab44ca8e50f122b39123482"
MAX_TOKENS = 2048
# Allowance is for a short answer, parser/marker and formatting tokens. This
# is deliberately NOT a claim about a strict reasoning-token counter.
TOTAL_ALLOWANCE = 32
PROMPT = (
    "For a calibration task, internally enumerate every integer from 1 through 100 "
    "and compute each cube independently, checking your work and summing the cubes. "
    "Do not use a shortcut in your private calculation. In the final answer, output "
    "only the integer sum, with no units or explanation."
)


def http_json(port: int, path: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    request = Request(
        f"http://127.0.0.1:{port}{path}",
        data=json.dumps(payload).encode() if payload is not None else None,
        headers={"Content-Type": "application/json"},
    )
    with urlopen(request, timeout=600 if payload is not None else 10) as response:
        body = json.load(response)
    if not isinstance(body, dict):
        raise ValueError("Expected an object from the local Korgis HTTP API")
    return body


def nonnegative_int(value: Any) -> int | None:
    return value if type(value) is int and value >= 0 else None


def summarize(body: dict[str, Any], budget: int | None) -> dict[str, Any]:
    choice = body["choices"][0]
    message = choice["message"]
    usage = body.get("usage") or {}
    details = usage.get("completion_tokens_details") or {}
    reasoning = message.get("reasoning_content") or body.get("thinking") or ""
    final = body.get("final_answer") or message.get("content") or ""
    return {
        "budget": budget,
        "completion_tokens": nonnegative_int(usage.get("completion_tokens")),
        "reasoning_tokens": nonnegative_int(details.get("reasoning_tokens")),
        "reasoning_present": isinstance(reasoning, str) and bool(reasoning.strip()),
        "short_final_answer": isinstance(final, str) and bool(re.fullmatch(r"[+-]?\d{1,20}", final.strip())),
        "finish_reason": choice.get("finish_reason"),
    }


def classify(baseline: dict[str, Any], point: dict[str, Any]) -> tuple[str, str]:
    budget = point["budget"]
    exact, total = point["reasoning_tokens"], point["completion_tokens"]
    baseline_exact, baseline_total = baseline["reasoning_tokens"], baseline["completion_tokens"]
    if exact is not None and (total is None or exact > total or (exact == 0 and point["reasoning_present"])):
        return "inconclusive", "inconsistent provider token counters"
    if not point["reasoning_present"] or not point["short_final_answer"] or point["finish_reason"] != "stop":
        return "fail", "no clean transition from reasoning to a short final answer"
    if not baseline["reasoning_present"]:
        return "inconclusive", "uncapped baseline did not expose reasoning"
    if exact is not None:
        if exact > budget:
            return "fail", "provider reasoning counter exceeds requested budget"
        if (baseline_exact is not None and baseline_total is not None
                and baseline_exact <= baseline_total and baseline_exact > budget):
            return "pass_measured", "provider reasoning count is bounded and uncapped baseline exceeds budget"
    # With no usable reasoning counter, compare total completion counts. A
    # short answer and bounded combined output are behavioral qualification,
    # not token-exact enforcement evidence. Never infer a reasoning count.
    if total is None or baseline_total is None:
        return "inconclusive", "missing usable completion counts"
    if total > budget + TOTAL_ALLOWANCE:
        return "fail", "combined completion exceeds budget plus short-output allowance"
    if baseline_total <= budget + TOTAL_ALLOWANCE:
        return "inconclusive", "uncapped baseline did not stress this budget"
    return "pass_behavioral", "short-answer total-token bound and uncapped baseline demonstrate budget sensitivity"


def validate_health(health: dict[str, Any]) -> str:
    if not health.get("ok") or health.get("backend") != "llama_server" or health.get("model_key") != MODEL:
        raise ValueError("Start Korgis with the exact Qwen thinking alias as the active model")
    if health.get("enable_thinking") is not True or (health.get("reasoning_controls") or {}).get("budget_supported") is not True:
        raise ValueError("Load both Qwen registry layers and the reasoning-controls Korgis revision")
    if health.get("inference_cache_max_entries") != 0:
        raise ValueError("Start Korgis with --inference-cache-max-entries 0")
    path = health.get("model_path")
    if not isinstance(path, str) or not path:
        raise ValueError("Korgis did not expose the active local artifact")
    digest = hashlib.sha256()
    with Path(path).expanduser().open("rb") as source:
        for chunk in iter(lambda: source.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != EXPECTED_SHA256:
        raise ValueError("Qwen artifact SHA256 differs from the MCB pinned artifact")
    return digest.hexdigest()


def probe(port: int, budget: int | None, sampling: dict[str, Any] | None = None) -> dict[str, Any]:
    payload = {
        "model": MODEL, "messages": [{"role": "user", "content": PROMPT}],
        "temperature": 0, "seed": 42, "max_tokens": MAX_TOKENS,
        "enable_thinking": True, "show_thinking": True, "stream": False,
    }
    if sampling:
        payload.update(sampling)
    if budget is not None:
        payload["reasoning_budget"] = budget
    return summarize(http_json(port, "/v1/chat/completions", payload), budget)



def publish_progress(output: Path, state: dict[str, Any]) -> None:
    """Atomic sidecar: readers never see half-written JSON or private responses."""
    path = output.with_suffix(".progress.json")
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        temporary.write_text(json.dumps(state) + "\n", encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def qualification_sampling(policy: str) -> tuple[dict, dict]:
    if policy == "legacy":
        return {}, {}
    root = Path(__file__).resolve().parents[1]
    # The qualifier deliberately remains runnable with the system Python, even
    # without installed MCB and its dataset/provider dependencies.
    path = root / "src" / "model_capability_bench" / "model_card_sampling.py"
    spec = importlib.util.spec_from_file_location("model_card_sampling", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Unable to load model-card sampling catalog")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.resolve_card_sampling(root, ("qwen3.8-27b-ud-q4km-compare-on",))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=1235)
    parser.add_argument("--budgets", default="32,64,128,256,512")
    parser.add_argument("--sampling-policy", choices=("legacy", "model-card"), default="legacy")
    parser.add_argument("--output", type=Path, required=True, help="New scratch evidence JSON path")
    args = parser.parse_args()
    try:
        budgets = [int(value) for value in args.budgets.split(",")]
    except ValueError:
        parser.error("budgets must be comma-separated integers")
    if not budgets or len(set(budgets)) != len(budgets) or any(b <= 0 or b >= MAX_TOKENS - TOTAL_ALLOWANCE for b in budgets):
        parser.error("budgets must be unique positive integers leaving room for the answer")
    if not 1 <= args.port <= 65535:
        parser.error("invalid port")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    sampling, sampling_metadata = qualification_sampling(args.sampling_policy)
    evidence: dict[str, Any] = {
        **sampling_metadata,
        "model_key": MODEL, "max_completion_tokens": MAX_TOKENS,
        "total_allowance": TOTAL_ALLOWANCE, "seed": 42,
        "prompt_sha256": hashlib.sha256(PROMPT.encode()).hexdigest(),
        "points": [], "status": "not_run",
    }
    started_at = time.time()

    def progress(phase: str, budget: int | None = None, step_started_at: float | None = None) -> None:
        publish_progress(args.output, {
            "schema_version": 1, "campaign": args.output.parent.name,
            **sampling_metadata,
            "model_key": MODEL, "suite": "advanced", "profile": "smoke",
            "port": args.port, "pid": os.getpid(), "budgets": budgets,
            "started_at": started_at, "updated_at": time.time(),
            "phase": phase, "current_budget": budget, "step_started_at": step_started_at,
            "baseline": evidence.get("baseline"), "points": evidence["points"],
            "status": evidence["status"], "error_type": evidence.get("error_type"),
        })

    # Exclusive creation protects earlier evidence and prevents accidental overwrite.
    with args.output.open("x", encoding="utf-8") as file:
        try:
            progress("validating", step_started_at=time.time())
            print("Validating active model, cache, artifact and capabilities", flush=True)
            evidence["artifact_sha256"] = validate_health(http_json(args.port, "/health"))
            print("Running uncapped control", flush=True)
            progress("baseline", step_started_at=time.time())
            started = time.monotonic()
            baseline = probe(args.port, None, sampling) if sampling else probe(args.port, None)
            baseline["elapsed_seconds"] = round(time.monotonic() - started, 3)
            evidence["baseline"] = baseline
            progress("between_probes")
            print(json.dumps(baseline), flush=True)
            for budget in budgets:
                print(f"Probing {budget} reasoning tokens", flush=True)
                progress("budget", budget, time.time())
                started = time.monotonic()
                point = probe(args.port, budget, sampling) if sampling else probe(args.port, budget)
                status, reason = classify(baseline, point)
                point.update(status=status, reason=reason, elapsed_seconds=round(time.monotonic() - started, 3))
                evidence["points"].append(point)
                progress("between_probes")
                print(json.dumps(point), flush=True)
            statuses = [point["status"] for point in evidence["points"]]
            evidence["status"] = ("pass_measured" if all(s == "pass_measured" for s in statuses)
                                  else "pass_behavioral" if all(s.startswith("pass_") for s in statuses)
                                  else "fail_or_inconclusive")
        except KeyboardInterrupt:
            evidence["status"] = "interrupted"
            print("Qualification interrupted", file=sys.stderr)
        except Exception as exc:
            evidence["status"] = "error"
            # Keep diagnostics on the local console; avoid persisting private paths.
            evidence["error_type"] = type(exc).__name__
            print(f"Qualification failed: {exc}", file=sys.stderr)
        finally:
            json.dump(evidence, file, indent=2)
            file.write("\n")
    progress("finished")
    print(f"Qualification: {evidence['status']}; evidence: {args.output}", flush=True)
    return 0 if evidence["status"].startswith("pass_") else 2


if __name__ == "__main__":
    sys.exit(main())
