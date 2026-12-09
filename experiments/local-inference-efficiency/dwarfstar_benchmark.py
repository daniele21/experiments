"""Operator-local campaign using the original pinned DwarfStar ds4-bench.

No native kernel port, download, server, admission discount or MTP inference.
"""
import argparse
import csv
import fcntl
import json
import math
import os
from pathlib import Path
import platform
import re
import subprocess
import tempfile
import time

import guarded_loader as guard
import host
import verify_inputs as vi

REVISION="807d81acad0eef16bf07fd2b15bc2c502b68e5e3"
MODEL="Qwen4-35B-A3B-Q4_K-Routed-BF16.gguf"
# Exact size and SHA256 from artifact_identity() in the pinned upstream downloader.
MODEL_SIZE=65350746112
MODEL_SHA256="53075caab1fd45822600dddcfe3ffcf9ba4de7b10ebcafacf9b69a1e47bb64b3"
PROMPT="speed-bench/promessi_sposi.txt"
PROFILES=("auto","2","4","8","12")
WORKLOADS={"smoke":(128,64,1024),"document":(2048,64,4096)}
FIELDS=("ctx_tokens","prefill_tokens","prefill_tps","gen_tokens","gen_tps",
        "gen_first_ms","gen_steady_tokens","gen_steady_tps","kvcache_bytes")
ROOT=Path(__file__).resolve().parent


def plan():
    return [{"profile":p,"workload":w,"prompt_tokens":WORKLOADS[w][0],
             "gen_tokens":WORKLOADS[w][1],"context_alloc":WORKLOADS[w][2]}
            for p in PROFILES for w in WORKLOADS]


def command(root,model,csv_path,profile,workload):
    if profile not in PROFILES or workload not in WORKLOADS:
        raise ValueError("unknown fixed profile")
    n,g,c=WORKLOADS[workload]
    cmd=[str(root/"ds4-bench"),"-m",str(model),"--metal","--ssd-streaming",
         "--prompt-file",str(root/PROMPT),"--ctx-start",str(n),"--ctx-max",str(n),
         "--ctx-alloc",str(c),"--gen-tokens",str(g),"--csv",str(csv_path)]
    if profile!="auto":cmd+=["--ssd-streaming-cache-experts",profile+"GB"]
    return cmd


def metrics(path,workload):
    if path.stat().st_size>65536:raise ValueError("unexpected CSV size")
    with path.open(newline="") as stream:
        r=csv.DictReader(stream)
        if tuple(r.fieldnames or ())!=FIELDS:raise ValueError("unexpected CSV fields")
        rows=list(r)
    if len(rows)!=1 or None in rows[0]:raise ValueError("expected one frontier")
    ints={"ctx_tokens","prefill_tokens","gen_tokens","gen_steady_tokens","kvcache_bytes"}
    out={k:int(v) if k in ints else float(v) for k,v in rows[0].items()}
    if any(not math.isfinite(v) or v<0 for v in out.values()):raise ValueError("invalid metric")
    n,g,_=WORKLOADS[workload]
    if out["ctx_tokens"]!=n or out["prefill_tokens"]!=n or not 1<=out["gen_tokens"]<=g:
        raise ValueError("unmatched token counts")
    if min(out["prefill_tps"],out["gen_tps"])<=0 or out["gen_steady_tokens"]>out["gen_tokens"]:
        raise ValueError("missing throughput")
    return out


def git(root,*args):
    return subprocess.check_output(["git","-C",str(root),*args],text=True,timeout=10).strip()


def checked_checkout(root,digest):
    if git(root,"rev-parse","HEAD")!=REVISION or git(root,"status","--porcelain","--untracked-files=no"):
        raise ValueError("upstream revision/working tree mismatch")
    for folder in ("metal",):
        tracked=set(git(root,"ls-files",folder).splitlines())
        actual={str(f.relative_to(root)) for f in (root/folder).rglob("*.metal")}
        if not actual or not actual<=tracked or any((root/f).is_symlink() for f in actual):
            raise ValueError("untracked or redirected Metal source")
    binary=root/"ds4-bench"
    if not os.access(binary,os.X_OK) or vi.digest_file(binary)[0]!=digest:
        raise ValueError("benchmark binary digest mismatch")
    if (root/PROMPT).is_symlink() or not (root/PROMPT).is_file():
        raise ValueError("public upstream prompt missing")
    return vi.stamp(binary.stat())


def sample():
    r=host.sample()
    r["runner_workers"]=host.runner_workers()
    if r["runner_workers"]!=0:raise guard.Refusal("local_runner_workers_not_zero")
    return r


def checked_sample(reference,previous,monitor):
    row=sample()
    guard.guard(row,reference,previous,reclaim_aware=True,sweep=True,campaign=True)
    monitor.check(row,time.monotonic())
    return row


def trial(root,model,profile,workload,reference,output,deadline):
    row={"profile":profile,"workload":workload,"outcome":"stopped",
         "quality_verified":False,"native_budget_authorized":False,"timeline":[]}
    child=None
    before=sample()
    previous=reference
    monitor=guard.ReclaimMonitor(sweep=True)
    start=time.monotonic()
    try:
        guard.guard(before,reference,previous,reclaim_aware=True,sweep=True,campaign=True)
        with tempfile.TemporaryDirectory(prefix="ds4-local-") as tmp:
            tmp=Path(tmp)
            csv_path=tmp/"result.csv"
            # Store only fixed public-fixture diagnostic logs locally; never upload.
            with (output/"native.log").open("xb") as log:
                env={"PATH":"/usr/bin:/bin:/usr/sbin:/sbin","HOME":str(tmp),
                     "TMPDIR":str(tmp),"LC_ALL":"C"}
                child=subprocess.Popen(command(root,model,csv_path,profile,workload),
                    cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
                while child.poll() is None:
                    if time.monotonic()>deadline or time.monotonic()-start>600:
                        raise guard.Refusal("trial_time_budget")
                    if log.tell()>4*1024*1024:raise guard.Refusal("native_log_limit")
                    current=checked_sample(reference,previous,monitor)
                    guard.guard(current,before,previous,reclaim_aware=True,sweep=True)
                    row["timeline"].append({"elapsed_s":time.monotonic()-start,**current,
                        "process":host.process(child.pid)})
                    previous=current
                    time.sleep(.5)
                if child.returncode!=0:raise guard.Refusal("native_exit_nonzero")
            row["metrics"]=metrics(csv_path,workload)
            row["outcome"]="measured"
    except guard.Refusal as exc:
        row["reason"]=str(exc)
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        row["reason"]="benchmark_or_evidence_failure"
    except KeyboardInterrupt:
        row["reason"]="operator_interrupted"
    finally:
        row["cleanup_complete"]=guard.cleanup(child)
        row["elapsed_s"]=time.monotonic()-start
        try:
            after=checked_sample(reference,previous,monitor)
            row["memory_after"]=after
            row["swap_delta_bytes"]=after["swap_bytes"]-before["swap_bytes"]
            row["peak_swap_growth_bytes"]=max(0,row["swap_delta_bytes"],
                *(r["swap_bytes"]-before["swap_bytes"] for r in row["timeline"]))
            if not row["timeline"]:raise guard.Refusal("missing_live_observations")
            if row["peak_swap_growth_bytes"]>0:
                row.update(outcome="stopped",reason="new_swap")
        except guard.Refusal as exc:
            row.update(outcome="stopped",reason=str(exc))
        if not row["cleanup_complete"]:row.update(outcome="stopped",reason="cleanup_failure")
    return row


def write_summary(path,data):
    tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data,indent=2,allow_nan=False)+"\n")
    tmp.replace(path)


def run(args):
    if platform.system()!="Darwin" or platform.machine()!="arm64" or os.environ.get("GITHUB_ACTIONS"):
        raise ValueError("operator-local Apple Silicon required")
    if not args.confirm_local_rehash:raise ValueError("explicit local rehash required")
    if not re.fullmatch(r"[a-f0-9]{64}",args.bench_sha256 or ""):
        raise ValueError("explicit trusted benchmark SHA256 required")
    root=Path(args.ds4_root).expanduser().resolve()
    model=Path(args.model).expanduser().absolute()
    if model.name!=MODEL or model.is_symlink() or model.stat().st_size!=MODEL_SIZE:
        raise ValueError("expected exact original DwarfStar Q4 model")
    dest=Path(args.evidence_dir).expanduser().resolve()
    repo=Path(git(ROOT,"rev-parse","--show-toplevel")).resolve()
    if any(dest==r or r in dest.parents for r in (root,repo)):
        raise ValueError("evidence outside source trees required")
    with open(Path.home()/".inference-efficiency-local-campaign.lock","a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        binary_stamp=checked_checkout(root,args.bench_sha256)
        reference=sample()
        guard.idle_preflight([],sample,reference=reference,reclaim_aware=True,sweep=True)
        digest,model_stamp=vi.digest_file(model,MODEL_SIZE,avoid_cache=True)
        if digest!=MODEL_SHA256:raise ValueError("model digest mismatch")
        guard.idle_preflight([],sample,reference=reference,reclaim_aware=True,sweep=True)
        dest.mkdir()
        schedule=[r for r in plan() if args.profile is None or r["profile"]==args.profile]
        if args.smoke_only:schedule=[r for r in schedule if r["workload"]=="smoke"]
        report={"schema":"dwarfstar-local-benchmark/v1","revision":REVISION,
                "model_sha256":digest,"bench_sha256":args.bench_sha256,
                "host_total_bytes":reference["total_bytes"],"host_os":platform.mac_ver()[0],
                "prompt_sha256":vi.digest_file(root/PROMPT)[0],
                "filesystem_cache":"uncontrolled","mtp":False,
                "physical_quality_verified":False,"serving_authorized":False,
                "trials":[],"complete":False}
        deadline=time.monotonic()+3600
        try:
            for i,item in enumerate(schedule):
                if time.monotonic()+30>deadline:raise guard.Refusal("campaign_time_budget")
                if vi.stamp(model.stat())!=model_stamp or vi.stamp((root/"ds4-bench").stat())!=binary_stamp:
                    raise guard.Refusal("artifact_changed")
                if git(root,"status","--porcelain","--untracked-files=no"):raise guard.Refusal("source_changed")
                guard.idle_preflight([],sample,reference=reference,reclaim_aware=True,sweep=True)
                directory=dest/f"{i+1:02d}-{item['profile']}-{item['workload']}"
                directory.mkdir()
                print(f"DS4_START={i+1}:{item['profile']}:{item['workload']}",flush=True)
                result=trial(root,model,item["profile"],item["workload"],reference,directory,deadline)
                report["trials"].append(result)
                write_summary(dest/"summary.json",report)
                print("DS4_RESULT="+json.dumps({k:v for k,v in result.items() if k!="timeline"}),flush=True)
                if result["outcome"]!="measured":raise guard.Refusal(result.get("reason","trial_stopped"))
            report["complete"]=True
        except guard.Refusal as exc:report["stopped_reason"]=str(exc)
        except (OSError,ValueError,subprocess.SubprocessError):report["stopped_reason"]="supervisor_failure"
        except KeyboardInterrupt:report["stopped_reason"]="operator_interrupted"
        finally:write_summary(dest/"summary.json",report)
    return 0 if report["complete"] else 1


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan",action="store_true")
    parser.add_argument("--profile",choices=PROFILES)
    parser.add_argument("--smoke-only",action="store_true")
    parser.add_argument("--confirm-local-rehash",action="store_true")
    for key in ("ds4-root","model","bench-sha256","evidence-dir"):
        parser.add_argument("--"+key)
    args=parser.parse_args()
    if args.plan:
        print(json.dumps({"revision":REVISION,"model":MODEL,"model_size_bytes":MODEL_SIZE,"model_sha256":MODEL_SHA256,"trials":plan(),
            "worker_count":0,"mtp":False,"serving_authorized":False},indent=2));return 0
    if not all(getattr(args,k) for k in ("ds4_root","model","bench_sha256","evidence_dir")):
        parser.error("local model, upstream checkout, exact SHA256 pins and new evidence directory required")
    return run(args)


if __name__=="__main__":raise SystemExit(main())
