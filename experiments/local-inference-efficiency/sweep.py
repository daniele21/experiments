"""Source-owned fixed matrix, safe continuation, exact output reference and replication.
Never launches a server or downloads a model. Each native child retains its own guard.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import statistics
import time
from types import SimpleNamespace
import uuid

import guarded_loader as g
import host
import lab
import verify_inputs as vi

GENERATION=("pipeline-2w","serial-2g","pipeline-2w-2g","pipeline-2w-4g","pipeline-2w-6g","pipeline-2w-8g")
PREFILL=("pipeline-2w","prefill-adaptive","prefill-compact","prefill-lookahead")
TOKEN_DIGEST="3a829d36c493c3ef82b8d4f5dca0843e0dc0b51569b94a500158c77671766b27"
PREFILL_ID=2695
SAFE_REFUSALS={"host_headroom","memory_not_settled","preflight_not_stable","preflight_warning_timeout","native_allocation_cap"}
DEVICE_REFUSALS={"device headroom unavailable","mapped device headroom unavailable","native allocation cap exceeded"}
PREFILL_REFUSALS={"Qwen cache pread: unsupported graph or insufficient slots for ubatch",
                 "Qwen compact prefill: unsupported wave matmul","Qwen compact prefill: unsupported expert graph",
                 "Qwen compact prefill: unsupported second lookup","Qwen compact prefill: unsupported routed operation"}

def plan():
    p=lab.campaign()["performance_screen"]["sweep"]
    if (tuple(p["generation_profiles"])!=GENERATION or tuple(p["prefill_profiles"])!=PREFILL
        or p["memory_policy"]!="reclaim-sweep" or p["replicates_top"]!=2 or p["repeat_additional"]!=2
        or p["reference"]["generation"]["token_ids_sha256"]!=TOKEN_DIGEST
        or p["reference"]["prefill"]["token_id"]!=PREFILL_ID
        or p["single_max_mib"]!=8192 or p["cumulative_max_mib"]!=12288
        or p["available_reserve_mib"]!=2048 or p["campaign_paging_cap_mib"]!=1024
        or p["trial_paging_cap_mib"]!=512 or p["paging_window_mib"]!=256 or p["paging_window_seconds"]!=5
        or p["hash_paging_cap_mib"]!=64 or p["bundle_verification"]!="once_per_campaign_with_stamp_rechecks"):
        raise ValueError("unexpected_sweep_plan")
    return p

def finite_positive(value):
    return type(value) in (int,float) and math.isfinite(value) and value>0

def qualify(report,profile,workload,args):
    if report.get("cleanup_complete") is not True:
        return "fatal","cleanup_not_confirmed"
    if report.get("status")!="observed":
        reason=report.get("reason")
        diagnostics=report.get("native_diagnostics") or {}
        codes=set(diagnostics.get("exception_codes",[]))
        # Headroom refusal during a pending allocation or before native work
        # is a capacity observation. Headroom loss during inference is not.
        if reason in SAFE_REFUSALS and not report.get("inference_exercised") and "context_ready" not in report.get("phases",{}):
            return "refused",reason
        if reason=="unexpected_eof" and codes and codes<=DEVICE_REFUSALS and not report.get("inference_exercised"):
            return "refused","device_or_native_capacity"
        if workload=="prefill" and reason=="unexpected_eof" and codes and codes<=PREFILL_REFUSALS:
            return "refused","experimental_graph_unsupported"
        return "fatal",reason or "unknown_refusal"
    identity=report.get("identity",{})
    cfg=report.get("effective_config",{})
    expected=g.profile_config(profile)
    io=(report.get("native_diagnostics") or {}).get("cache_io") or {}
    m=report.get("metrics",{})
    gen=report.get("generation",{})
    if (report.get("variant")!=profile or report.get("scope")!=("guarded_inference" if workload=="generation" else "guarded_prefill_probe")
        or report.get("prefill_strategy")!="native" or report.get("identity_verified") is not True
        or report.get("memory_policy")!="reclaim-sweep" or report.get("inference_exercised") is not True
        or report.get("serving_authorized") is not False or report.get("comparable") is not False
        or not report.get("phases",{}).get("released") or (report.get("native_exit") or {}).get("before_cleanup")!=0
        or identity.get("model_manifest_sha256")!=vi.MANIFEST or identity.get("binary_sha256")!=args.expected_binary_sha256
        or identity.get("source")!=args.expected_source or identity.get("tree")!=args.expected_tree
        or any(cfg.get(k)!=v for k,v in expected.items())
        or type(cfg.get("actual_ubatch")) is not int or not 1<=cfg["actual_ubatch"]<=expected["ubatch"]
        or io.get("workers")!=expected["io_workers"] or io.get("pipeline")!=int(expected["io_pipeline"]) or io.get("file_only")!=1
        or not finite_positive(io.get("logical_bytes"))
        or any(type(io.get(k)) is not int or io[k]<0 for k in ("cache_hits","cache_misses"))
        or not finite_positive(m.get("prefill_tps")) or gen.get("complete") is not True):
        return "fatal","missing_or_inconsistent_evidence"
    if workload=="generation":
        tokens=gen.get("tokens")
        if (gen.get("prompt_tokens")!=10 or gen.get("stop")!="limit" or not isinstance(tokens,list) or len(tokens)!=64
            or not finite_positive(m.get("decode_tps"))):
            return "regression","generation_geometry"
        ids=[t.get("token_id") for t in tokens]
        if any(type(x) is not int or not 0<=x<2**31 for x in ids):
            return "fatal","invalid_token_ids"
        digest=hashlib.sha256(json.dumps(ids,separators=(",",":")).encode()).hexdigest()
        if digest!=TOKEN_DIGEST:
            return "regression","greedy_reference_mismatch"
    elif (gen.get("prompt_tokens")!=32 or gen.get("stop")!="prefill_only" or gen.get("tokens")!=[]
          or type(gen.get("sampled_token_id")) is not int or gen["sampled_token_id"]!=PREFILL_ID):
        return "regression","prefill_reference_mismatch"
    return "qualified","exact_reference_match"

def host_check(reference=None):
    row=host.sample()
    if host.runner_workers()!=1:
        raise g.Refusal("shared_runner_busy_or_unavailable")
    g.guard(row,reference or row,reference or row,reclaim_aware=True,sweep=True,campaign=True)
    return row

def winners(rows):
    eligible=[r for r in rows if r["workload"]=="generation" and r["qualification"]=="qualified"]
    return [r["profile"] for r in sorted(eligible,key=lambda r:-r["metrics"]["decode_tps"])[:2]]

def medians(rows,selected):
    result=[]
    for profile in selected:
        all_rows=[r for r in rows if r["workload"]=="generation" and r["profile"]==profile]
        valid=[r for r in all_rows if r["qualification"]=="qualified"]
        if len(all_rows)==len(valid)==3:
            speeds=[r["metrics"]["decode_tps"] for r in valid]
            result.append({"profile":profile,"observations":3,"median_decode_tps":statistics.median(speeds),
                           "min_decode_tps":min(speeds),"max_decode_tps":max(speeds),
                           "median_prefill_tps":statistics.median(r["metrics"]["prefill_tps"] for r in valid)})
    return sorted(result,key=lambda r:-r["median_decode_tps"])

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for key in ("first-shard","candidate-dir","expected-source","expected-tree","expected-binary-sha256","evidence-dir"):
        parser.add_argument("--"+key,required=True)
    parser.add_argument("--confirm-isolated-sweep-and-rehash",required=True,action="store_true")
    parser.add_argument("--require-single-runner",required=True,action="store_true")
    args=parser.parse_args()
    p=plan()
    dest=Path(args.evidence_dir)
    if not dest.is_dir() or dest.is_symlink() or any(dest.glob("trial-*.json")):
        raise SystemExit("new run-owned evidence directory required")
    rows=[]; selected=[]; stopped=None; reference=None
    bundle_session=vi.BundleSession()
    campaign_id=uuid.uuid4().hex
    start=time.monotonic()
    def summary():
        return {"schema":"inference-efficiency-sweep/v1","campaign_id":campaign_id,
                "reference":p["reference"],"trials":rows,"selected_for_replication":selected,
                "memory_limits":{k:p[k] for k in ("campaign_paging_cap_mib","trial_paging_cap_mib","paging_window_mib","paging_window_seconds","hash_paging_cap_mib","available_reserve_mib")},
                "bundle_verification":p["bundle_verification"],
                "replicated_profiles":medians(rows,selected),"stopped_reason":stopped,
                "complete":stopped is None and len(rows)==len(GENERATION)+len(PREFILL)+2*len(selected),
                "elapsed_s":time.monotonic()-start,"serving_authorized":False}
    def trial(profile,workload):
        nonlocal stopped
        host_check(reference)
        seq=len(rows)+1
        print(f"QWEN4_SWEEP_START={seq}:{workload}:{profile}",flush=True)
        request=SimpleNamespace(**vars(args),command="guarded-infer" if workload=="generation" else "guarded-prefill",
                                profile=profile,prefill_strategy="native",prompt_tokens=32,
                                memory_policy="reclaim-sweep",campaign_reference=reference,bundle_session=bundle_session)
        report=g.run(request)
        qualification,reason=qualify(report,profile,workload,args)
        report.update(sweep_id=campaign_id,sweep_trial=seq,qualification=qualification,qualification_reason=reason)
        if qualification in ("regression","fatal") and report.get("status")=="observed":
            report["status"]="failed"
        saved=lab.save(report)
        (dest/f"trial-{seq:02d}-{workload}-{profile}.json").write_bytes(saved.read_bytes())
        row={"trial":seq,"profile":profile,"workload":workload,"qualification":qualification,"reason":reason,
             "metrics":report.get("metrics",{}),"effective_config":report.get("effective_config",{}),
             "cleanup_complete":report.get("cleanup_complete"),"identity_verified":report.get("identity_verified"),
             "pending_request":report.get("pending_request"),"native_diagnostics":report.get("native_diagnostics"),
             "bundle_verification":report.get("bundle_verification"),"reclaim_observation":report.get("reclaim_observation")}
        rows.append(row)
        print("QWEN4_SWEEP_RESULT="+json.dumps(row,allow_nan=False,separators=(",",":")),flush=True)
        # Recheck shared host and cumulative campaign pressure before continuing.
        if qualification=="fatal":
            stopped=reason
            raise g.Refusal(reason)
        host_check(reference)
    try:
        reference=host_check()
        for profile in GENERATION:
            trial(profile,"generation")
        for profile in PREFILL:
            trial(profile,"prefill")
        selected=winners(rows)
        for _ in range(2):
            for profile in reversed(selected) if _==0 else selected:
                trial(profile,"generation")
    except (g.Refusal,OSError,ValueError,TypeError,KeyError) as exc:
        # Only known, path-free refusal codes in reports; unexpected errors fail closed.
        stopped=stopped or (str(exc) if isinstance(exc,g.Refusal) else "campaign_execution_failure")
    finally:
        report=summary()
        (dest/"sweep-summary.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print("QWEN4_SWEEP_SUMMARY="+json.dumps({k:v for k,v in report.items() if k!="trials"},allow_nan=False,separators=(",",":")),flush=True)
    # A safe refusal is an experiment observation, not a workflow infrastructure failure.
    # Require at least one qualified inference and no correctness regression.
    return 0 if report["complete"] and selected and not any(r["qualification"] in ("fatal","regression") for r in rows) else 1

if __name__=="__main__":
    raise SystemExit(main())
