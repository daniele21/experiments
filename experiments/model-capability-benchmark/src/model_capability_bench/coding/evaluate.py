"""Objective coding score and static diagnostics; expected answers stay on the host."""

from __future__ import annotations

import ast
import json
import math
from collections.abc import Mapping
from typing import Any

from model_capability_bench.coding.sandbox import SandboxUnavailable, execute

MAX_CODE_CHARS = 64_000


def analyse(code: str) -> dict[str, Any]:
    lines = sum(bool(s.strip()) for s in code.splitlines())
    try:
        tree = ast.parse(code)
    except (SyntaxError, ValueError, RecursionError):
        return {
            "syntax_valid": 0,
            "code_lines": lines,
            "cyclomatic_complexity": None,
            "static_risk_count": None,
        }
    nodes = list(ast.walk(tree))
    branches = sum(
        isinstance(
            n,
            (
                ast.If,
                ast.For,
                ast.AsyncFor,
                ast.While,
                ast.IfExp,
                ast.ExceptHandler,
                ast.comprehension,
                ast.match_case,
            ),
        )
        for n in nodes
    )
    branches += sum(len(n.values) - 1 for n in nodes if isinstance(n, ast.BoolOp))
    risks = sum(
        isinstance(n, ast.Call)
        and isinstance(n.func, ast.Name)
        and n.func.id in {"eval", "exec", "compile", "__import__"}
        for n in nodes
    )
    risks += sum(
        isinstance(n, (ast.Import, ast.ImportFrom))
        and any(
            name.split(".")[0]
            in {"subprocess", "socket", "ctypes", "pickle", "marshal", "multiprocessing"}
            for name in (
                [a.name for a in n.names] if isinstance(n, ast.Import) else [n.module or ""]
            )
        )
        for n in nodes
    )
    return {
        "syntax_valid": 1,
        "code_lines": lines,
        "cyclomatic_complexity": 1 + branches,
        "static_risk_count": risks,
    }


def encode(value):
    """Match the typed representation emitted by the isolated function worker."""
    if isinstance(value, list):
        return {"list": [encode(v) for v in value]}
    if isinstance(value, dict):
        pairs = [[encode(k), encode(v)] for k, v in value.items()]
        return {"dict": sorted(pairs, key=lambda p: json.dumps(p[0], sort_keys=True))}
    return value


def equal(left, right, atol: float = 0):
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        # Python numeric equality is the upstream convention, including bool/int.
        if left == right:
            return True
        return bool(atol and math.isclose(left, right, abs_tol=atol, rel_tol=0.0))
    if type(left) is not type(right):
        return False
    if isinstance(left, list):
        return len(left) == len(right) and all(equal(a, b, atol) for a, b in zip(left, right))
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(equal(left[k], right[k], atol) for k in left)
    return left == right


def evaluate_functional(code: str, expected: Mapping, *, image: str, timeout: int) -> dict:
    mode = expected["mode"]
    tests = expected.get("tests", [])
    if mode == "function":
        payload = {
            "mode": mode,
            "entry_point": expected["entry_point"],
            "inputs": [t["args"] for t in tests],
        }
        if all("expected" in t for t in tests):
            truth = [{"value": encode(t["expected"])} for t in tests]
        else:
            result = execute(
                {**payload, "code": expected["reference"]}, image=image, timeout=timeout
            )
            truth = result.get("results")
            if (
                result["status"] != "ok"
                or not isinstance(truth, list)
                or len(truth) != len(tests)
                or any(not isinstance(t, dict) or "value" not in t for t in truth)
            ):
                raise SandboxUnavailable("Reference solution failed; corpus needs validation")
        got = execute({**payload, "code": code}, image=image, timeout=timeout)
        outcomes = got.get("results")
        if got["status"] == "ok" and isinstance(outcomes, list) and len(outcomes) == len(truth):
            passed = sum(
                isinstance(a, dict)
                and "value" in a
                and equal(a["value"], b["value"], expected.get("atol", 0))
                for a, b in zip(outcomes, truth)
            )
            runtime_error = any(not isinstance(a, dict) or "error" in a for a in outcomes)
        else:
            passed = 0
            runtime_error = got["status"] != "timeout"
        total = len(tests)
        timed_out = got["status"] == "timeout"
    elif mode == "stdin":
        got = execute(
            {"mode": mode, "code": code, "inputs": [t["stdin"] for t in tests]},
            image=image,
            timeout=timeout,
        )
        outcomes = got.get("results")
        total = len(tests)
        passed = 0
        runtime_error = False
        timed_out = got["status"] == "timeout"
        if got["status"] == "ok" and isinstance(outcomes, list) and len(outcomes) == total:
            for a, b in zip(outcomes, tests):
                if a.get("status") == "ok":
                    passed += str(a.get("stdout", "")).split() == b["expected"].split()
                elif a.get("status") == "timeout":
                    timed_out = True
                else:
                    runtime_error = True
        else:
            runtime_error = not timed_out
    elif mode == "unittest":
        payload = {"mode": mode, "test_code": expected["test_code"]}
        reference = execute(
            {**payload, "code": expected["reference"]}, image=image, timeout=timeout
        )
        r = reference.get("results", {})
        if (
            reference["status"] != "ok"
            or not isinstance(r, dict)
            or not isinstance(r.get("total"), int)
            or r["total"] <= 0
            or r.get("ran") != r["total"]
            or r.get("passed") != r["total"]
        ):
            raise SandboxUnavailable("BigCodeBench reference tests did not all pass")
        total = r["total"]
        got = execute({**payload, "code": code}, image=image, timeout=timeout)
        g = got.get("results")
        valid = (
            got["status"] == "ok"
            and isinstance(g, dict)
            and g.get("total") == total
            and g.get("ran") == total
            and type(g.get("passed")) is int
            and 0 <= g["passed"] <= total
        )
        passed = g["passed"] if valid else 0
        timed_out = got["status"] == "timeout"
        runtime_error = bool(g.get("runtime_error")) if valid else not timed_out
    else:
        raise ValueError(f"Unknown coding test protocol: {mode}")
    if not total:
        raise SandboxUnavailable("Empty coding test suite")
    return {
        "pass_at_1": int(passed == total and not runtime_error and not timed_out),
        "test_pass_rate": passed / total,
        "runtime_error": int(runtime_error),
        "timeout": int(timed_out),
        "passed_tests": passed,
        "total_tests": total,
        "sandbox_elapsed_ms": got.get("elapsed_ms"),
    }
