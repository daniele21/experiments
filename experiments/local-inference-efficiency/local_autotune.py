"""Operator-local sequential Qwen4 autotune on Apple Silicon.

Requires a clean checkout matching an independently trusted native artifact.
No GitHub dispatch, model downloads, live GPU resize, serving or label changes.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import platform
import subprocess
import time
from types import SimpleNamespace
import uuid

import autotune
import guarded_loader as g
import host
import sweep
import verify_inputs as vi

ROOT=Path(__file__).resolve().parent
LIMIT_SECONDS=78*60


def git(*args):
    return subprocess.check_output(["git","-C",str(ROOT),*args],text=True,timeout=10).strip()


def host_check(reference=None):
    row=host.sample()
    row["runner_workers"]=host.runner_workers()
    if row["runner_workers"]!=0:raise g.Refusal("local_runner_workers_not_zero")
    g.guard(row,reference or row,reference or row,reclaim_aware=True,sweep=True,campaign=True)
    return row


def recoverable(report):
    if (report.get("reason") not in sweep.SAFE_REFUSALS or report.get("cleanup_complete") is not True
            or report.get("inference_exercised") or "context_ready" in report.get("phases",{})):
        return False
    rows=list(report.get("timeline",[]))
    for group in report.get("preflight_memory",{}).values():rows.extend(group)
    if report.get("memory_after") is not None:rows.append(report["memory_after"])
    return bool(rows) and all(r.get("runner_workers")==0 and r.get("native_pressure") in (1,2) for r in rows)


def recover(report,reference):
    before=report.get("memory_before") or next(iter(report.get("preflight_memory",{}).get("before_hash",[])),None)
    if before is None:raise g.Refusal("missing_recovery_reference")
    rows=[]
    g.idle_preflight(rows,lambda:host_check(reference),reference=before,reclaim_aware=True,sweep=True)
    return rows


def write(path,value):
    with path.open("x") as stream:
        json.dump(value,stream,indent=2,allow_nan=False);stream.write("\n")


def run(args):
    if platform.system()!="Darwin" or platform.machine()!="arm64" or os.environ.get("GITHUB_ACTIONS"):
        raise ValueError("local Apple Silicon operator terminal required")
    if not args.confirm_local_rehash:raise ValueError("explicit local rehash confirmation required")
    pins={k:getattr(args,k) for k in ("expected_source","expected_tree","expected_binary_sha256")}
    if not all(vi.ishex(pins[k],n) for k,n in (("expected_source",40),("expected_tree",40),("expected_binary_sha256",64))):
        raise ValueError("exact artifact pins required")
    if git("rev-parse","HEAD^{tree}")!=pins["expected_tree"] or git("status","--porcelain","--untracked-files=all"):
        raise ValueError("clean checkout must match trusted artifact full tree")
    checkout=Path(git("rev-parse","--show-toplevel")).resolve()
    dest=Path(args.evidence_dir).expanduser().resolve()
    if dest==checkout or checkout in dest.parents:raise ValueError("evidence outside source checkout required")
    g.artifact(args.candidate_dir,pins["expected_source"],pins["expected_tree"],pins["expected_binary_sha256"],generate=True)
    dest.mkdir(parents=False)
    reference=host_check()
    session=vi.BundleSession(avoid_cache=True)
    rows=[];screen=[];paired=[];candidate=None;stop=None;started=time.monotonic()
    run_id=uuid.uuid4().hex
    skipped=set()

    def summary():
        decision=autotune.decide(paired,candidate,args.objective)
        if stop is not None:
            decision.update(recommended_profile=None,physical_performance_verified=False,reason="campaign_stopped")
        return {"schema":"qwen4-local-autotune/v1","run_id":run_id,"pins":pins,
            "model_manifest_sha256":vi.MANIFEST,"host_total_bytes":reference["total_bytes"],
            "host_machine":platform.machine(),"host_os":platform.mac_ver()[0],
            "filesystem_cache":"uncontrolled_no_forced_eviction","worker_count":0,
            "screen_profiles":list(autotune.profiles()),"trials":rows,"candidate":candidate,
            "decision":decision,"stopped_reason":stop,"complete":stop is None and len(screen)==len(autotune.profiles()) and (candidate is None or len(paired)==6),
            "elapsed_s":time.monotonic()-started,"serving_authorized":False}

    def save():
        tmp=dest/"summary.tmp"
        tmp.write_text(json.dumps(summary(),indent=2,allow_nan=False)+"\n")
        tmp.replace(dest/"summary.json")

    def trial(profile,stage):
        if time.monotonic()-started+300>LIMIT_SECONDS:raise g.Refusal("campaign_time_budget")
        host_check(reference)
        index=len(rows)+1
        if profile in skipped:
            row={"trial":index,"profile":profile,"stage":stage,"outcome":"skipped","reason":"prior_capacity_refusal","metrics":{}}
        else:
            req=SimpleNamespace(command="guarded-infer",profile=profile,first_shard=args.first_shard,
                candidate_dir=args.candidate_dir,**pins,local_campaign=True,require_single_runner=False,
                memory_policy="reclaim-sweep",prefill_strategy="native",campaign_reference=reference,bundle_session=session)
            print(f"LOCAL_AUTOTUNE_START={index}:{stage}:{profile}",flush=True)
            report=g.run(req)
            write(dest/f"trial-{index:02d}-{profile}.json",report)
            outcome,reason=autotune.qualify(report,profile,pins)
            row={"trial":index,"profile":profile,"stage":stage,"outcome":outcome,"reason":reason,
                 "metrics":report.get("metrics",{}),"cleanup_complete":report.get("cleanup_complete"),
                 "effective_config":report.get("effective_config",{})}
        rows.append(row)
        (screen if stage=="screen" else paired).append(row)
        save()
        print("LOCAL_AUTOTUNE_RESULT="+json.dumps(row,separators=(",",":"),allow_nan=False),flush=True)
        if row["outcome"]=="refused":
            if not recoverable(report):raise g.Refusal("capacity_recovery_not_verified")
            row["recovery_samples"]=recover(report,reference);save()
            skipped.add(profile)
        elif row["outcome"] not in ("qualified","skipped"):
            raise g.Refusal(reason)
        host_check(reference)
        return row

    # One local campaign at a time; per-child guarded lock also remains.
    with open(Path.home()/".inference-efficiency-local-campaign.lock","a") as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            for profile in autotune.profiles():
                result=trial(profile,"screen")
                if profile==autotune.BASELINE and result["outcome"]!="qualified":
                    raise g.Refusal("baseline_not_qualified")
            candidate=autotune.screening_winner(screen,args.objective);save()
            if candidate:
                for pair in autotune.pair_order(candidate):
                    for profile in pair:trial(profile,"replicate")
            else:
                # Single baseline observation is insufficient for a decision.
                pass
        except g.Refusal as exc:stop=str(exc)
        except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):stop="local_campaign_supervisor_failure"
        except KeyboardInterrupt:stop="operator_interrupted"
        finally:
            save()
    return 0 if summary()["complete"] else 1


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan",action="store_true")
    parser.add_argument("--objective",choices=autotune.METRICS,default="decode_tps")
    for key in ("first-shard","candidate-dir","expected-source","expected-tree","expected-binary-sha256","evidence-dir"):
        parser.add_argument("--"+key)
    parser.add_argument("--confirm-local-rehash",action="store_true")
    args=parser.parse_args()
    if args.plan:
        print(json.dumps({"screen":autotune.profiles(),"max_matched_replication_trials":6,
            "worker_count":0,"memory_policy":"reclaim-sweep","objective":args.objective,
            "serving_authorized":False},indent=2));return 0
    if not all(getattr(args,k) for k in ("first_shard","candidate_dir","expected_source","expected_tree","expected_binary_sha256","evidence_dir")):
        parser.error("exact local artifact, GGUF, pins and new evidence directory required")
    return run(args)


if __name__=="__main__":raise SystemExit(main())
