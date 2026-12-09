"""Evidence-gated expert residency planning between contexts.

Read-only planning from measured physical profiles and macOS guard samples.
No live reallocations, eviction of existing buffers, allocation permission,
or substitution for ResourceManager/guarded_loader.
"""
import argparse
import json
from pathlib import Path

GIB=1024**3
MIB=1024**2
PROFILES=(1,2,4,6,8)
FLOOR=4*GIB
MAX_SAMPLE_AGE=15
MIN_HOLD_SECONDS=120


def integer(x):return type(x) is int and x>=0


def plan(samples, measurements, *, current_gib, now, last_change, identity, context_idle):
    if (current_gib not in PROFILES or type(current_gib) is not int
        or not integer(now) or not integer(last_change) or last_change>now
        or not isinstance(identity,str) or not identity or type(context_idle) is not bool
        or not isinstance(samples,list) or not 3<=len(samples)<=120):
        raise ValueError("invalid residency input")
    def out(action,reason,target=None):
        return {"schema":"expert-residency-plan/v1","action":action,"reason":reason,
                "current_cache_gib":current_gib,"target_cache_gib":target,
                "requires_fresh_guarded_context":target is not None and target!=current_gib,
                "allocation_authorized":False,"live_resize_supported":False}
    keys=("timestamp","available_estimate_bytes","compressor_bytes","swap_bytes",
          "pageouts_bytes","swapouts_bytes","native_pressure","runner_workers")
    if any(any(not integer(r.get(k)) for k in keys) for r in samples):
        return out("hold","unknown_host_counters")
    if any(r["timestamp"]>now for r in samples) or any(a["timestamp"]>=b["timestamp"] for a,b in zip(samples,samples[1:])):
        return out("hold","invalid_sample_clock")
    tail=samples[-3:]
    if now-tail[0]["timestamp"]>MAX_SAMPLE_AGE:
        return out("hold","stale_host_samples")
    if any(r["runner_workers"]>1 for r in tail):
        return out("hold","host_not_exclusive")
    if any(r["native_pressure"] not in (1,2) for r in tail):
        return out("stop","critical_or_unknown_pressure")
    for a,b in zip(tail,tail[1:]):
        if any(b[k]<a[k] for k in ("pageouts_bytes","swapouts_bytes")):
            return out("hold","paging_counter_reset")
    paging=max(max(r[k]-tail[0][k] for r in tail) for k in ("swap_bytes","pageouts_bytes","swapouts_bytes"))
    available=min(r["available_estimate_bytes"] for r in tail)
    if not context_idle:
        if paging>16*MIB or available<FLOOR:
            return out("stop","running_context_pressure")
        return out("hold","active_context_no_live_resize",current_gib)
    if paging>16*MIB or available<FLOOR:
        lower=[n for n in PROFILES if n<current_gib]
        return out("recreate_lower","pressure_or_paging",max(lower)) if lower else out("stop","minimum_cache_pressure")
    # Upsizing requires a stable, normal window and a minimum residence time.
    if any(r["native_pressure"]!=1 for r in tail):
        return out("hold","warning_no_growth",current_gib)
    if now-last_change<MIN_HOLD_SECONDS:
        return out("hold","hysteresis",current_gib)
    if max(r["compressor_bytes"] for r in tail)-tail[0]["compressor_bytes"]>64*MIB:
        return out("hold","compressor_growth",current_gib)
    if max(r["available_estimate_bytes"] for r in tail)-available>128*MIB or paging>0:
        return out("hold","unstable_host",current_gib)
    qualified={}
    for m in measurements:
        n=m.get("cache_gib")
        if (type(n) is int and n in PROFILES and m.get("identity")==identity
            and m.get("quality_pass") is True and m.get("cleanup_complete") is True
            and m.get("swap_growth_bytes")==0 and type(m.get("repetitions")) is int and m["repetitions"]>=3
            and type(m.get("prefill_tps")) in (int,float) and 0<m["prefill_tps"]<1e6
            and type(m.get("decode_tps")) in (int,float) and 0<m["decode_tps"]<1e6):
            if n in qualified:return out("hold","duplicate_measurement_profile",current_gib)
            qualified[n]=m
    if current_gib not in qualified:return out("hold","baseline_not_qualified",current_gib)
    current=qualified[current_gib]
    feasible=[]
    # One step only; exact next profile must have replicated evidence.
    larger=[n for n in PROFILES if n>current_gib]
    if larger:
        n=min(larger)
        m=qualified.get(n)
        if m and available>=FLOOR+(n-current_gib)*GIB:
            # Both metrics must not regress; one must improve materially.
            p=m["prefill_tps"]/current["prefill_tps"]
            d=m["decode_tps"]/current["decode_tps"]
            if min(p,d)>=0.98 and max(p,d)>=1.10:feasible.append(n)
    if feasible:return out("recreate_higher","qualified_marginal_gain",max(feasible))
    return out("hold","no_qualified_safe_growth",current_gib)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence",type=Path,help="local sanitized host samples and matched physical profile summaries")
    args=parser.parse_args()
    if args.evidence.stat().st_size>1024*1024:parser.error("evidence limit")
    data=json.loads(args.evidence.read_text())
    print(json.dumps(plan(**data),indent=2))


if __name__=="__main__":main()
