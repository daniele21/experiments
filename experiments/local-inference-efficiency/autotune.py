"""Exact-report, paired Qwen4 optimization selection; no inferred serving approval."""
import math
import statistics
from types import SimpleNamespace
import sweep
import guarded_loader as guard
import verify_inputs as vi

BASELINE="pipeline-2w"
# Only fixed native profiles; optional candidates appear when merged into
# the exact guarded artifact and Python profile contract.
PROFILE_ORDER=(BASELINE,"serial-1g","pipeline-1w","pipeline-4w",
    "pipeline-batched-2w","pipeline-age-2w","pipeline-decay-2w",
    "serial-direct-1g","pipeline-predictive-2w","pipeline-2w-2g",
    "pipeline-2w-4g","pipeline-2w-6g","pipeline-2w-8g")
METRICS=("prefill_tps","decode_tps")
REPEATS=3
MIN_GAIN=1.10
MIN_NONREGRESSION=.98


def profiles():
    return tuple(p for p in PROFILE_ORDER if p in guard.PROFILES)


def positive(x):
    return type(x) in (float,int) and math.isfinite(x) and x>0


def qualify(report,profile,pins):
    if profile not in profiles():return "fatal","unknown_tuning_profile"
    outcome,reason=sweep.qualify(report,profile,"generation",SimpleNamespace(**pins))
    if outcome!="qualified":return outcome,reason
    m=report["metrics"]
    if any(type(m.get(k)) is not int for k in ("peak_swap_growth_bytes","swap_delta_bytes","allocated_bytes")):
        return "fatal","missing_resource_evidence"
    if m["peak_swap_growth_bytes"]>0 or m["swap_delta_bytes"]>0:
        return "excluded","new_swap"
    if m["allocated_bytes"]<=0 or any(not positive(m.get(k)) for k in (*METRICS,"ttft_s")):
        return "fatal","missing_measurement"
    if m.get("timing_scope")!="synchronized_native_compute_including_inline_guard_waits":
        return "fatal","timing_scope_mismatch"
    samples=report.get("timeline",[])
    if not samples or any(r.get("runner_workers")!=0 or r.get("native_pressure") not in (1,2) for r in samples):
        return "fatal","local_host_observation_missing"
    for row in (report.get("memory_before",{}),report.get("memory_after",{})):
        if row.get("runner_workers")!=0 or row.get("native_pressure") not in (1,2):
            return "fatal","local_host_boundary_missing"
    if report.get("effective_config",{}).get("actual_ubatch")!=8:
        return "fatal","unmatched_ubatch"
    return "qualified","exact_reference_no_new_swap"


def screening_winner(rows,objective):
    if objective not in METRICS:raise ValueError("invalid objective")
    if len({r["profile"] for r in rows})!=len(rows):raise ValueError("duplicate screen profile")
    baseline=next((r for r in rows if r["profile"]==BASELINE and r["outcome"]=="qualified"),None)
    if baseline is None:return None
    candidates=[]
    for r in rows:
        if r["profile"]==BASELINE or r["outcome"]!="qualified":continue
        ratios={k:r["metrics"][k]/baseline["metrics"][k] for k in METRICS}
        if ratios[objective]>=MIN_GAIN and min(ratios.values())>=MIN_NONREGRESSION:
            candidates.append((r,ratios[objective]))
    if not candidates:return None
    return max(candidates,key=lambda x:(x[1],-x[0]["metrics"]["allocated_bytes"],x[0]["profile"]))[0]["profile"]


def pair_order(candidate):
    if candidate not in profiles() or candidate==BASELINE:raise ValueError("invalid candidate")
    return ((BASELINE,candidate),(candidate,BASELINE),(BASELINE,candidate))


def decide(rows,candidate,objective):
    if objective not in METRICS:raise ValueError("invalid objective")
    out={"schema":"qwen4-local-autotune-decision/v1","baseline":BASELINE,"candidate":candidate,
         "objective":objective,"recommended_profile":None,"serving_authorized":False,
         "allocation_authorized":False,"physical_performance_verified":False}
    if candidate is None:return out|{"reason":"no_screen_candidate"}
    order=pair_order(candidate)
    if len(rows)!=2*REPEATS:return out|{"reason":"incomplete_replication"}
    ratios={k:[] for k in METRICS}
    for i,expected in enumerate(order):
        pair=rows[2*i:2*i+2]
        if tuple(r["profile"] for r in pair)!=expected or any(r.get("outcome")!="qualified" for r in pair):
            return out|{"reason":"invalid_or_unqualified_pair"}
        lookup={r["profile"]:r["metrics"] for r in pair}
        for k in METRICS:
            a,b=lookup[BASELINE].get(k),lookup[candidate].get(k)
            if not positive(a) or not positive(b):return out|{"reason":"missing_measurement"}
            ratios[k].append(b/a)
    med={k:statistics.median(v) for k,v in ratios.items()}
    win=med[objective]>=MIN_GAIN and min(med.values())>=MIN_NONREGRESSION
    return out|{"reason":"paired_gain" if win else "paired_gain_not_reproduced",
        "recommended_profile":candidate if win else BASELINE,
        "paired_ratios":ratios,"median_ratios":med,"replications":REPEATS,
        "physical_performance_verified":True}
