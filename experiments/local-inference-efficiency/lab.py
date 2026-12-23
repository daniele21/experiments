"""Plan and explicit, non-managed loopback smoke. No runtime launch."""
import argparse
import datetime as dt
import http.client
import json
import math
from pathlib import Path
import platform
import re
import subprocess
import time
from urllib.parse import urlsplit
import uuid

ROOT = Path(__file__).resolve().parent
GUARDED_COMMANDS = ("guarded-load","guarded-infer","guarded-prefill")

def campaign():
    return json.loads((ROOT / "campaign.json").read_text())

def endpoint(value):
    p = urlsplit(value)
    if (p.scheme != "http" or p.hostname not in ("127.0.0.1", "::1")
        or p.username or p.password or p.path not in ("", "/")
        or p.query or p.fragment or p.port is None):
        raise ValueError("Explicit loopback HTTP endpoint with port required")
    return p.hostname, p.port

def request(address, method, path, body=None):
    conn = http.client.HTTPConnection(*address, timeout=60)
    try:
        conn.request(method, path, body=None if body is None else json.dumps(body),
                     headers={"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError("HTTP status " + str(response.status))
        raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError("Response exceeds limit")
        result = json.loads(raw)
        if not isinstance(result, dict):
            raise ValueError("Response must be an object")
        return result
    finally:
        conn.close()

def sysctl(key):
    if platform.system() != "Darwin":
        return None
    try:
        return subprocess.check_output(["sysctl", "-n", key], text=True, timeout=3).strip()
    except (OSError, subprocess.SubprocessError):
        return None

def memory():
    raw = sysctl("vm.swapusage") or ""
    match = re.search(r"used\s*=\s*([0-9.]+)([KMG])", raw)
    swap = round(float(match[1]) * 1024 ** {"K":1,"M":2,"G":3}[match[2]]) if match else None
    pressure = sysctl("kern.memorystatus_vm_pressure_level")
    return {"swap_bytes": swap, "native_pressure": int(pressure) if pressure in ("1","2","4") else None}

def number(value):
    return value if type(value) in (int,float) and math.isfinite(value) and value >= 0 else None

def run_smoke(args):
    addr = endpoint(args.endpoint)
    c = campaign()
    variant = next((v for v in c["variants"] if v["id"] == args.variant), None)
    if not variant or not args.confirm_existing_runtime:
        raise ValueError("Known variant and explicit existing-runtime confirmation required")
    before = memory()
    report = {"schema":"inference-efficiency-run/v1","run_id":uuid.uuid4().hex,
              "created_at":dt.datetime.now(dt.timezone.utc).isoformat(),
              "campaign":c["id"],"variant":variant["id"],"runtime":variant["runtime"],
              "workload":"smoke","scope":"external_endpoint_smoke",
              "identity_verified":False,"comparable":False,"status":"blocked",
              "host":{"system":platform.system(),"machine":platform.machine()},
              "memory_before":before,"metrics":{}}
    try:
        if before["native_pressure"] != 1 or before["swap_bytes"] is None:
            report["reason"] = "macOS normal measured pressure and swap required"
            return report
        listing = request(addr,"GET","/v1/models")
        if not any(isinstance(m,dict) and m.get("id")==args.model for m in listing.get("data",[])):
            report["reason"] = "requested model not exposed by endpoint"
            return report
        w = c["workloads"][0]
        started = time.monotonic()
        result = request(addr,"POST","/v1/chat/completions",
                         {"model":args.model,"messages":[{"role":"user","content":w["prompt"]}],
                          "max_tokens":w["max_tokens"],"temperature":0,"stream":False})
        elapsed = time.monotonic()-started
        choices = result.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise ValueError("No completion")
        message = choices[0].get("message")
        if not isinstance(message, dict) or not isinstance(message.get("content"), str) or not message["content"].strip():
            raise ValueError("No text completion")
        usage = result.get("usage") or {}
        timings = result.get("timings") or {}
        if not isinstance(usage, dict) or not isinstance(timings, dict):
            raise ValueError("Invalid metric object")
        report["metrics"] = {"elapsed_s":elapsed,"prompt_tokens":number(usage.get("prompt_tokens")),
                             "completion_tokens":number(usage.get("completion_tokens")),
                             "decode_tps":number(timings.get("predicted_per_second")),
                             "prefill_tps":number(timings.get("prompt_per_second")),
                             "ttft_s":None,"peak_footprint_bytes":None}
        report["status"] = "observed"
    except (OSError, ValueError, RuntimeError, TypeError, http.client.HTTPException):
        report["status"] = "failed"
        report["reason"] = "endpoint request or response failure; verify runtime idle before retry"
    finally:
        after = memory()
        report["memory_after"] = after
        a,b = before["swap_bytes"],after["swap_bytes"]
        report["metrics"]["swap_delta_bytes"] = b-a if a is not None and b is not None else None
    return report

def save(report):
    out = ROOT / "results/raw"
    out.mkdir(parents=True,exist_ok=True)
    file = out / (report["run_id"]+".json")
    with file.open("x") as stream:
        json.dump(report,stream,indent=2,allow_nan=False)
        stream.write("\n")
    return file

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command",required=True)
    sub.add_parser("plan")
    sub.add_parser("ui")
    bundle = sub.add_parser("verify-bundle")
    bundle.add_argument("--first-shard",required=True)
    bundle.add_argument("--confirm-local-rehash",action="store_true",required=True)
    candidate = sub.add_parser("verify-candidate")
    candidate.add_argument("--candidate-dir",required=True)
    candidate.add_argument("--expected-source",required=True)
    candidate.add_argument("--expected-tree",required=True)
    for command in GUARDED_COMMANDS:
        loader = sub.add_parser(command)
        for key in ("first-shard","candidate-dir","expected-source","expected-tree","expected-binary-sha256"):
            loader.add_argument("--"+key,required=True)
        loader.add_argument("--confirm-isolated-load-and-rehash",required=True,action="store_true")
        loader.add_argument("--require-single-runner",action="store_true",help="Required for central physical task")
        if command!="guarded-load":
            from guarded_loader import PROFILES
            loader.add_argument("--profile",choices=tuple(PROFILES),default="serial-1g")
            loader.add_argument("--memory-policy",choices=("strict","reclaim-aware","reclaim-sweep"),default="strict",help="Reclaim-sweep: explicit bounded capacity campaign only")
        if command=="guarded-prefill":
            loader.add_argument("--prompt-tokens",type=int,choices=(1,4,8,32,64),default=1)
            loader.add_argument("--prefill-strategy",choices=("native","chunked","boundary-outputs"),default="native")
        if command=="guarded-infer":
            loader.add_argument("--capture-public-trace", action="store_true", help="Opt-in fixed public smoke trace; aggregate only")
            loader.add_argument("--prefill-strategy",choices=("native","chunked"),default="native")
    smoke = sub.add_parser("smoke")
    for arg in ("endpoint","model","variant"):
        smoke.add_argument("--"+arg,required=True)
    smoke.add_argument("--confirm-existing-runtime",action="store_true")
    args = parser.parse_args()
    if args.command=="plan":
        print(json.dumps(campaign(),indent=2))
        return 0
    if args.command=="ui":
        from serve_ui import main as serve
        serve()
        return 0
    if args.command in ("verify-bundle","verify-candidate"):
        from verify_inputs import verify_bundle,verify_candidate
        try:
            evidence = verify_bundle(args.first_shard) if args.command=="verify-bundle" else verify_candidate(args.candidate_dir,args.expected_source,args.expected_tree)
        except (OSError,ValueError,TypeError):
            print("Input verification failed; no model load authorized")
            return 2
        print(json.dumps(evidence,indent=2))
        return 0
    if args.command=="guarded-prefill" and args.prefill_strategy!="native" and args.prompt_tokens!=32:
        parser.error("non-native probe requires exactly 32 prompt tokens")
    if args.command in GUARDED_COMMANDS:
        from guarded_loader import run
        report=run(args)
    elif args.command=="smoke":
        report=run_smoke(args)
    else:
        parser.error("unhandled command")
    print(save(report))
    return 0 if report["status"]=="observed" else 1

if __name__=="__main__":
    raise SystemExit(main())
