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
        try:
            before=encode(args)
            value=encode(fn(*args))
            results.append({"value":value,"mutated":encode(args)!=before})
        except Exception as exc: results.append({"error":type(exc).__name__})
print(json.dumps(results,allow_nan=False))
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
    if data["mode"] != "function":
        raise ValueError("Unknown sandbox mode")
    result = run_child(FUNCTION, json.dumps(data).encode(), 15)
    if result["status"] == "ok":
        try:
            result["results"] = json.loads(result.pop("stdout"))
        except (ValueError, TypeError):
            result = {"status": "runtime_error"}
    # Timing is descriptive sandbox execution time, not LLM inference latency.
    result["elapsed_ms"] = (time.perf_counter() - started) * 1000
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
