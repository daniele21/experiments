#!/usr/bin/env python3
"""Private, read-only MCB baseline audit and controlled DwarfStar replay.

Run via uv run --frozen python scripts/diagnose_qwen4_quality.py.
Never writes to results/runs or the published dashboard.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import hashlib
import json
from pathlib import Path
import re
import statistics
import time
import urllib.request

import yaml
from model_capability_bench.providers.parsing import parse_chat_response_content

ROOT = Path(__file__).resolve().parents[1]
BASELINE = "dwarfstar-core-20261209T133937Z"
CHAT = "qwen4-35b-a3b-chat"
REASONER = "qwen4-35b-a3b-reasoner"
DATASETS = {
    "qa-abstention-controlled-v2": ("qa-abstention", 60),
    "math-reasoning-controlled-v2": ("mathematical-reasoning", 40),
    "math-reasoning-controlled-v3": ("mathematical-reasoning", 40),
}
# Reproduce the historical request first, then isolate greedy sampling,
# recommended chat sampling and reasoning effort. One server, serial requests.
CONFIGS = {
    "E1-baseline": {"model": CHAT, "temperature": 0},
    "E2-greedy": {"model": CHAT, "temperature": 0, "presence_penalty": 0},
    "E3-chat-native": {"model": CHAT, "temperature": 0.7, "top_p": 0.8,
                       "top_k": 20, "min_p": 0, "presence_penalty": 1.5},
    "E4-think-low-greedy": {"model": REASONER, "reasoning_effort": "low",
                            "temperature": 0, "presence_penalty": 0},
    "E5-think-low-native": {"model": REASONER, "reasoning_effort": "low",
                            "temperature": 1.0, "top_p": 0.95, "top_k": 20,
                            "min_p": 0, "presence_penalty": 0},
    "E6-think-high-native": {"model": REASONER, "reasoning_effort": "high",
                             "temperature": 1.0, "top_p": 0.95, "top_k": 20,
                             "min_p": 0, "presence_penalty": 0},
}
SCHEMAS = {
    "qa-abstention": {"type": "object", "properties": {
        "answer": {"type": "string"}, "abstain": {"type": "boolean"}},
        "required": ["answer", "abstain"], "additionalProperties": False},
    "mathematical-reasoning": {"type": "object", "properties": {
        "answer": {"type": "string"}}, "required": ["answer"],
        "additionalProperties": False},
}


def read_jsonl(path):
    with path.open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def normalize(s):
    return " ".join(str(s).strip().lower().split())


def number(s):
    try:
        return format(Decimal(str(s).strip()).normalize(), "f")
    except InvalidOperation:
        return normalize(s)


def classify(task, expected, prediction, valid=True):
    if task == "qa-abstention":
        if not valid or not isinstance(prediction, dict) or not isinstance(
            prediction.get("answer"), str
        ) or type(prediction.get("abstain")) is not bool:
            return False, "invalid_output"
        answer, abstain = prediction["answer"], prediction["abstain"]
        if not expected["answerable"]:
            return abstain, "correct_abstention" if abstain else "false_answer"
        if abstain:
            return False, "false_abstention"
        if normalize(answer) == normalize(expected["answer"]):
            return True, "correct_answer"
        # Candidate for HUMAN review only, not a relaxed accuracy metric.
        target = normalize(expected["answer"])
        if target and re.search(r"(?<!\w)" + re.escape(target) + r"(?!\w)", normalize(answer)):
            return False, "possible_format_mismatch"
        return False, "wrong_answer"
    answer = prediction.get("answer") if isinstance(prediction, dict) else prediction
    if not valid or not isinstance(answer, str) or not answer.strip():
        return False, "invalid_output"
    correct = number(answer) == number(expected)
    return correct, "correct_answer" if correct else "wrong_answer"


def latest_completed(run):
    states = {}
    for row in read_jsonl(run / "state.jsonl"):
        states[row["case_id"]] = row
    completed = {(k, r["attempt"]) for k, r in states.items()
                 if r["status"] == "completed"}
    raw = {(r["case_id"], r["attempt"]): r["record"]
           for r in read_jsonl(run / "raw.jsonl")}
    evals = {(r["case_id"], r["attempt"]): r
             for r in read_jsonl(run / "evaluation.jsonl")}
    for key in sorted(completed):
        if key not in raw or key not in evals:
            raise ValueError(f"Missing completed evidence: {key}")
        yield evals[key], raw[key]


def baseline_cases(run):
    catalog = {}
    checksums = {}
    for ds, (task, count) in DATASETS.items():
        path = ROOT / "data" / (ds + ".yaml")
        data = path.read_bytes()
        checksums[ds] = hashlib.sha256(data).hexdigest()
        for case in yaml.safe_load(data)["cases"]:
            catalog[(ds, case["sample_id"])] = (task, case)
    rows = []
    for outer, raw in latest_completed(run):
        ev = outer["record"]
        ds = ev.get("metadata", {}).get("dataset_id") or outer.get("metadata", {}).get("dataset_id")
        key = (ds, ev["sample_id"])
        if ds not in DATASETS:
            continue
        if key not in catalog:
            raise ValueError(f"Unknown baseline case: {key}")
        task, case = catalog[key]
        if ev["task_id"] != task or ev["expected"] != case["expected"]:
            raise ValueError(f"Dataset drift: {key}")
        if raw["model_id"] != CHAT or raw["run_id"] != BASELINE:
            raise ValueError(f"Unexpected historical model/run: {key}")
        pred = ev["prediction"]
        correct, category = classify(task, case["expected"], pred, ev["valid"])
        metric = "qa_correct" if task == "qa-abstention" else "final_answer_accuracy"
        recorded = next(m["value"] for m in ev["metrics"] if m["name"] == metric)
        if float(correct) != recorded:
            raise ValueError(f"Local scorer differs from historical metric: {key}")
        response = raw.get("raw_output")
        finish = None
        if isinstance(response, dict) and response.get("choices"):
            finish = response["choices"][0].get("finish_reason")
        rows.append({"dataset": ds, "task": task, "case": case,
                     "prediction": pred, "correct": correct, "category": category,
                     "finish_reason": finish, "latency_ms": raw["latency_ms"],
                     "output_tokens": raw.get("output_tokens")})
    counts = Counter(r["dataset"] for r in rows)
    if counts != Counter({ds: count for ds, (_, count) in DATASETS.items()}):
        raise ValueError(f"Incomplete baseline selection: {counts}")
    if len({(r["dataset"], r["case"]["sample_id"]) for r in rows}) != len(rows):
        raise ValueError("Duplicate selected cases")
    return sorted(rows, key=lambda r: (r["dataset"], r["case"]["sample_id"])), checksums


def summarize(rows):
    out = {}
    for ds in DATASETS:
        group = [r for r in rows if r["dataset"] == ds]
        if not group:
            continue
        by_family = {}
        for family in sorted({r["case"]["metadata"]["family"] for r in group}):
            subset = [r for r in group if r["case"]["metadata"]["family"] == family]
            by_family[family] = {"n": len(subset), "correct": sum(r["correct"] for r in subset)}
        out[ds] = {
            "n": len(group), "correct": sum(r["correct"] for r in group),
            "accuracy": sum(r["correct"] for r in group) / len(group),
            "categories": dict(Counter(r["category"] for r in group)),
            "finish_reasons": dict(Counter(str(r.get("finish_reason")) for r in group)),
            "latency_p50_ms": statistics.median(r["latency_ms"] for r in group),
            "output_tokens": sum(r.get("output_tokens") or 0 for r in group),
            "families": by_family,
        }
    return out


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def api(base, endpoint, payload=None):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    req = urllib.request.Request(base + endpoint,
        data=json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None,
        headers={"Content-Type": "application/json"})
    with opener.open(req, timeout=300) as response:
        return json.load(response)


def replay(base, row, config, instructions, max_tokens):
    task, case = row["task"], row["case"]
    schema = SCHEMAS[task]
    payload = {
        **config, "max_tokens": max_tokens, "seed": 42,
        "messages": [
            {"role": "system", "content": instructions[task]},
            {"role": "user", "content": json.dumps(
                {"input": case["input"], "response_schema": schema}, ensure_ascii=False)},
        ],
    }
    started = time.monotonic()
    response = api(base, "/chat/completions", payload)
    elapsed = (time.monotonic() - started) * 1000
    choice = response["choices"][0]
    message = choice["message"]
    content = message.get("content") or ""
    try:
        prediction = parse_chat_response_content(content, response_schema=schema)
        valid = True
    except (ValueError, TypeError):
        prediction, valid = None, False
    correct, category = classify(task, case["expected"], prediction, valid)
    return {"dataset": row["dataset"], "task": task, "case": case,
            "prediction": prediction, "correct": correct, "category": category,
            "finish_reason": choice.get("finish_reason"),
            "latency_ms": elapsed, "output_tokens": (response.get("usage") or {}).get("completion_tokens"),
            "request": payload, "response": response,
            "baseline_correct": row["correct"]}


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, default=ROOT / "results/runs" / BASELINE)
    parser.add_argument("--base-url", default="http://127.0.0.1:8080/v1")
    parser.add_argument("--variants", nargs="+", choices=list(CONFIGS), default=list(CONFIGS))
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--context-verified", action="store_true",
                        help="Operator verified server context covers prompt + 2048 generated tokens")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        qa = {"answerable": True, "answer": "Elena"}
        assert classify("qa-abstention", qa, {"answer": "Elena", "abstain": False}) == (True, "correct_answer")
        assert classify("qa-abstention", qa, {"answer": "Elena leads Atlas.", "abstain": False}) == (False, "possible_format_mismatch")
        assert classify("qa-abstention", qa, {"answer": "", "abstain": True}) == (False, "false_abstention")
        assert classify("qa-abstention", {"answerable": False, "answer": ""}, {"answer": "", "abstain": True}) == (True, "correct_abstention")
        assert classify("qa-abstention", qa, {"answer": "Elena", "abstain": "false"}) == (False, "invalid_output")
        assert classify("mathematical-reasoning", "1.0", {"answer": "1"}) == (True, "correct_answer")
        print("SELF_TEST_OK")
        return
    if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]+/v1", args.base_url):
        parser.error("Use an explicit private IPv4 loopback endpoint")
    if args.execute and not args.context_verified:
        parser.error("--execute requires --context-verified")
    rows, checksums = baseline_cases(args.baseline)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    output = ROOT / "results/scratch" / ("qwen4-quality-" + stamp)
    output.mkdir(parents=True, exist_ok=False)
    summary = {"baseline": summarize(rows), "variants": {}, "dataset_sha256": checksums,
               "baseline_run": BASELINE, "max_tokens": 2048, "status": "audit_only"}
    write_json(output / "baseline-cases.json", rows)
    write_json(output / "summary.json", summary)
    print("OUTPUT_DIR=" + str(output), flush=True)
    print(json.dumps(summary, indent=2), flush=True)
    if not args.execute:
        return
    tasks = yaml.safe_load((ROOT / "tasks.yaml").read_text())["tasks"]
    instructions = {task: tasks[task]["options"]["instruction"] for task in SCHEMAS}
    advertised = {m["id"] for m in api(args.base_url, "/models")["data"]}
    needed = {CONFIGS[name]["model"] for name in args.variants}
    if not needed <= advertised:
        raise ValueError(f"Missing model aliases: {needed - advertised}")
    summary["status"] = "running"
    write_json(output / "summary.json", summary)
    try:
        for name in dict.fromkeys(args.variants):
            config = CONFIGS[name]
            results = []
            with (output / (name + ".jsonl")).open("x", encoding="utf-8") as handle:
                for i, row in enumerate(rows, 1):
                    result = replay(args.base_url, row, config, instructions, 2048)
                    results.append(result)
                    handle.write(json.dumps(result, ensure_ascii=False) + "\n")
                    handle.flush()
                    print(f"{name} {i}/{len(rows)} {result['category']}", flush=True)
            metrics = summarize(results)
            for ds, metric in metrics.items():
                group = [r for r in results if r["dataset"] == ds]
                metric["fixed"] = sum(r["correct"] and not r["baseline_correct"] for r in group)
                metric["regressed"] = sum(not r["correct"] and r["baseline_correct"] for r in group)
            summary["variants"][name] = {"config": config, "metrics": metrics}
            write_json(output / "summary.json", summary)
        summary["status"] = "complete"
    except Exception as exc:
        summary["status"] = "failed"
        summary["error"] = str(exc)
        raise
    finally:
        write_json(output / "summary.json", summary)


if __name__ == "__main__":
    main()
