"""Bounded profile planner for measured native bank geometry.

Choose a safe fixed graph profile (1/2/3 waves) before context allocation,
not dynamic graph mutation. Never extrapolate speed or relax native admission.
"""
import argparse
import json
from pathlib import Path
from prefill_geometry import assess

PROFILES={1:"prefill-adaptive",2:"prefill-compact",3:"prefill-compact-3w"}
QUALIFIED_CEILING=32  # existing native experimental graph ceiling; not a performance proof


def candidates(banks,active,requested=32,*,graph_ceiling=QUALIFIED_CEILING):
    if (not isinstance(banks,list) or not 1<=len(banks)<=4096 or type(active) is not int or active<=0
        or type(requested) is not int or requested<=0 or type(graph_ceiling) is not int
        or not 1<=graph_ceiling<=QUALIFIED_CEILING):
        raise ValueError("invalid prefill inputs")
    if len({b["bank"] for b in banks})!=len(banks):raise ValueError("duplicate bank")
    for bank in banks:
        if type(bank["bank"]) is not int or bank["bank"]<0 or type(bank["slots"]) is not int or bank["slots"]<=0:
            raise ValueError("invalid bank geometry")
    ceiling=min(requested,graph_ceiling)
    rows=[]
    for waves,profile in PROFILES.items():
        limit=min(assess(b["experts"],active,min(b["slots"],b["experts"]),ceiling,waves)["conservative_ubatch"] for b in banks)
        # Native profile requires one whole token in a bank (even compact).
        if min(b["slots"] for b in banks)<active:limit=0
        if not limit:continue
        per_bank=[{"bank":b["bank"],**assess(b["experts"],active,min(b["slots"],b["experts"]),limit,waves)} for b in banks]
        rows.append({"profile":profile,"waves":waves,"ubatch":limit,
                     "graph_waves_upper":waves,"bank_geometry":per_bank,
                     "requested_ubatch_covered":limit==requested,
                     "native_inference_authorized":False})
    return rows


def select(banks,active,requested=32,measurements=None):
    rows=candidates(banks,active,requested)
    if not rows:return {"status":"infeasible","candidates":[]}
    # Geometry alone ranks capacity, then graph simplicity. Actual physical
    # measured throughput may override only among qualified exact profiles.
    eligible=[r for r in rows if r["ubatch"]==min(requested,QUALIFIED_CEILING)]
    if not eligible:eligible=[r for r in rows if r["ubatch"]==max(x["ubatch"] for x in rows)]
    chosen=min(eligible,key=lambda r:r["waves"])
    measured=[]
    for r in eligible:
        m=(measurements or {}).get(r["profile"])
        if (isinstance(m,dict) and m.get("ubatch")==r["ubatch"] and m.get("quality_pass") is True
                and m.get("identity_match") is True and m.get("swap_growth_bytes")==0
                and type(m.get("repetitions")) is int and m["repetitions"]>=3
                and type(m.get("prefill_tps")) in (int,float) and 0<m["prefill_tps"]<1e6):
            measured.append((m["prefill_tps"],r))
    if len(measured)==len(eligible):
        chosen=max(measured,key=lambda x:(x[0],-x[1]["waves"]))[1]
        reason="matched_qualified_measurement"
    else:reason="capacity_then_fewest_waves"
    return {"status":"planned","selection_reason":reason,"chosen":chosen,"candidates":rows,
            "requested":requested,"native_graph_ceiling":QUALIFIED_CEILING,
            "native_inference_authorized":False,"physical_performance_unverified":reason!="matched_qualified_measurement"}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("geometry",type=Path)
    parser.add_argument("--active",type=int,required=True)
    parser.add_argument("--ubatch",type=int,default=32)
    args=parser.parse_args()
    if args.geometry.stat().st_size>1024*1024:parser.error("geometry limit")
    print(json.dumps(select(json.loads(args.geometry.read_text()),args.active,args.ubatch),indent=2))


if __name__=="__main__":main()
