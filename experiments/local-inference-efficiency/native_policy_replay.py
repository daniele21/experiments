"""Compare exact candidate score formulas on bounded public traces, offline."""
import argparse
import json
from pathlib import Path
from bank_geometry import match_trace
from native_trace import read_trace
from class_lru_replay import replay_class_lru


def compare(rows,banks,telemetry):
    joined=match_trace(banks,telemetry)
    if joined is None:
        raise ValueError("native bank geometry mismatch")
    if not 1<=len(rows)<=10000 or sum(len(r["experts"]) for r in rows)>100000:
        raise ValueError("public route cap")
    capacities={b["bank"]:b["slots"] for b in joined}
    costs={str(b["bank"]):b["expert_payload_bytes"] for b in joined}
    results=[]
    for mode in ("class-lru","age","decay"):
        out=replay_class_lru(rows,capacities,mode)
        if out["status"]=="simulated":
            out["logical_miss_payload_bytes"]=sum(costs[k]*v["misses"] for k,v in out["banks"].items())
        results.append({"policy":mode,**out})
    return {"schema":"native-policy-replay/v1","actual_slots_verified":True,
            "native_parity_verified":False,"physical_inference":False,"results":results}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace",type=Path)
    parser.add_argument("--geometry",type=Path,required=True)
    parser.add_argument("--confirm-public-fixture",required=True,action="store_true")
    args=parser.parse_args()
    if args.trace.stat().st_size>4*1024*1024 or args.geometry.stat().st_size>1024*1024:
        parser.error("bounded public smoke only")
    with args.trace.open("rb") as stream:banks,rows=read_trace(stream,include_tokens=True)
    print(json.dumps(compare(rows,banks,json.loads(args.geometry.read_text())),indent=2))


if __name__=="__main__":main()
