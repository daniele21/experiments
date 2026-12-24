"""Runs INSIDE the pinned disposable container. Never import or execute candidate on host."""

from __future__ import annotations

import json
import subprocess
import sys
import time

# The function child gets inputs, not oracle outputs or reference implementation.
FUNCTION = r"""
import contextlib,json,sys
def encode(v):
    if v is None or type(v) in (str,int,float,bool): return v
    if isinstance(v,list): return {"list":[encode(x) for x in v]}
    if isinstance(v,tuple): return {"tuple":[encode(x) for x in v]}
    if isinstance(v,dict):
        pairs=[[encode(k),encode(x)] for k,x in v.items()]
        return {"dict":sorted(pairs,key=lambda p:json.dumps(p[0],sort_keys=True))}
    if isinstance(v,set): return {"set":sorted((encode(x) for x in v),key=lambda p:json.dumps(p,sort_keys=True))}
    raise TypeError("Unsupported output type")
data=json.load(sys.stdin)
scope={"__name__":"candidate"}; results=[]
with open("/dev/null","w") as sink, contextlib.redirect_stdout(sink):
    exec(compile(data["code"],"<candidate>","exec"),scope)
    fn=scope[data["entry_point"]]
    for args in data["inputs"]:
        try: results.append({"value":encode(fn(*args))})
        except Exception as exc: results.append({"error":type(exc).__name__})
print(json.dumps(results,allow_nan=False))
"""

# Native BigCodeBench unit tests. Test code is only inside that disposable container.
UNITTEST = r"""
import io,json,sys,unittest,contextlib
data=json.load(sys.stdin); scope={"__name__":"candidate"}
with open("/dev/null","w") as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
    exec(compile(data["code"],"<candidate>","exec"),scope)
    exec(compile(data["test_code"],"<tests>","exec"),scope)
    suite=unittest.defaultTestLoader.loadTestsFromTestCase(scope["TestCases"])
    count=suite.countTestCases()
    result=unittest.TextTestRunner(stream=io.StringIO()).run(suite)
print(json.dumps({"total":count,"ran":result.testsRun,"passed":result.testsRun-len(result.failures)-len(result.errors)-len(result.skipped)-len(result.expectedFailures),"runtime_error":bool(result.errors)}))
"""


def run_child(source, value, seconds):
    try:
        # Child environment is restricted by the container; no host env is forwarded.
        result = subprocess.run(
            [sys.executable, "-I", "-B", "-c", source],
            input=value,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=seconds,
            check=False,
        )
        if result.returncode:
            return {"status": "runtime_error"}
        if len(result.stdout) > 2_000_000:
            return {"status": "output_limit"}
        return {"status": "ok", "stdout": result.stdout.decode("utf-8", errors="strict")}
    except subprocess.TimeoutExpired:
        return {"status": "timeout"}
    except UnicodeError:
        return {"status": "runtime_error"}


def main():
    data = json.load(sys.stdin)
    started = time.perf_counter()
    if data["mode"] == "stdin":
        results = []
        for value in data["inputs"]:
            results.append(run_child(data["code"], (value + "\n").encode(), 4))
        result = {"status": "ok", "results": results}
    elif data["mode"] in ("function", "unittest"):
        result = run_child(
            FUNCTION if data["mode"] == "function" else UNITTEST, json.dumps(data).encode(), 15
        )
        if result["status"] == "ok":
            try:
                result["results"] = json.loads(result.pop("stdout"))
            except (ValueError, TypeError):
                result = {"status": "runtime_error"}
    else:
        raise ValueError("Unknown sandbox mode")
    # Timing is descriptive sandbox execution time, not LLM inference latency.
    result["elapsed_ms"] = (time.perf_counter() - started) * 1000
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
