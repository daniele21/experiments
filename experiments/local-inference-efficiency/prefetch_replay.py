"""Causal predictive prefetch replay with bounded staging, no device access.

Predict next lookup using only preceding observations. Never insert speculative
weights into the resident cache. Model one-lookup staging lifetime and logical
payload, not SSD latency, native hit rate, or actual overlap.
"""
import argparse
from collections import Counter, defaultdict, OrderedDict
import json
from pathlib import Path

MAX_RECORDS=10000
MAX_ROUTES=100000
MAX_PREDICTED=64
MAX_BANKS=64


def validate(rows,banks,slots,staging_bytes,max_experts):
    if (not 1<=len(rows)<=MAX_RECORDS or not 1<=len(banks)<=MAX_BANKS
        or type(staging_bytes) is not int or not 0<=staging_bytes<=64*1024*1024
        or type(max_experts) is not int or not 0<=max_experts<=MAX_PREDICTED):
        raise ValueError("invalid bounded replay configuration")
    info={}; layer_bank={}
    for b in banks:
        bank,es,bs,ls=(b[k] for k in ("bank","experts","expert_payload_bytes","layers"))
        if (type(bank) is not int or bank<0 or bank in info or type(es) is not int
            or not 1<=es<=65536 or type(bs) is not int or not 1<=bs<=2**40
            or not isinstance(ls,list) or not ls or len(set(ls))!=len(ls)):
            raise ValueError("invalid bank")
        if any(type(l) is not int or not 0<=l<4096 or l in layer_bank for l in ls):
            raise ValueError("invalid layer mapping")
        info[bank]=(es,bs)
        for l in ls:layer_bank[l]=bank
    if set(slots)!=set(info) or any(type(v) is not int or not 1<=v<=65536 for v in slots.values()):
        raise ValueError("invalid capacity")
    total=0
    for row in rows:
        b,l,ids=(row[k] for k in ("bank","layer","experts"))
        if (type(b) is not int or type(l) is not int or layer_bank.get(l)!=b or b not in info
            or not isinstance(ids,list) or not ids or any(type(e) is not int or not 0<=e<info[b][0] for e in ids)):
            raise ValueError("invalid trace route")
        total+=len(ids)
        if total>MAX_ROUTES:raise ValueError("route limit")
    return info


class Predictor:
    """Previous-layer transition plus hot experts in predicted layer.
    Counts update AFTER each observed lookup; no future access.
    """
    def __init__(self):
        self.transitions=defaultdict(Counter)
        self.hot=defaultdict(Counter)
        self.previous=None

    def observe(self, target, keys):
        if self.previous is not None:
            self.transitions[self.previous][target]+=1
        self.hot[target].update(keys)
        self.previous=target

    def predict(self):
        if self.previous is None or not self.transitions[self.previous]:
            return None,[]
        target=min(self.transitions[self.previous],key=lambda t:(-self.transitions[self.previous][t],t))
        return target,sorted(self.hot[target],key=lambda k:(-self.hot[target][k],k))


def replay(rows,banks,slots,*,staging_bytes,max_experts,train_records):
    info=validate(rows,banks,slots,staging_bytes,max_experts)
    if type(train_records) is not int or not 1<=train_records<len(rows):
        raise ValueError("invalid chronological split")
    predictor=Predictor()
    for row in rows[:train_records]:
        b,l=row["bank"],row["layer"]
        predictor.observe((b,l),set((l,e) for e in row["experts"]))
    # The measured cache is cold. Training state is predictor-only.
    resident=defaultdict(OrderedDict)
    pending=set()
    stats=Counter()
    for i,row in enumerate(rows[train_records:]):
        b,l=row["bank"],row["layer"]
        keys=tuple(dict.fromkeys((l,e) for e in row["experts"]))
        protected=set(keys)
        if len(protected)>slots[b]:
            return {"status":"infeasible","record":train_records+i,"required_slots":len(protected)}
        res=resident[b]
        consumed=set()
        for key in keys:
            if key in res:
                stats["hits"]+=1
                res.move_to_end(key)
                continue
            stats["misses"]+=1
            bs=info[b][1]
            stats["demand_payload_bytes"]+=bs
            if (b,key) in pending:
                consumed.add((b,key))
                stats["prefetch_used_bytes"]+=bs
            else:
                stats["blocking_miss_payload_bytes"]+=bs
            if len(res)==slots[b]:
                victim=next(k for k in res if k not in protected)
                del res[victim]
            res[key]=None
        stats["prefetch_wasted_bytes"]+=sum(info[bank][1] for bank,key in pending-consumed)
        pending.clear()
        predictor.observe((b,l),protected)
        # No speculation after the last measured lookup.
        if i+1==len(rows)-train_records:continue
        target,ranked=predictor.predict()
        if target is None:continue
        bank,_=target
        bs=info[bank][1]
        budget=min(max_experts,staging_bytes//bs)
        if not budget:continue
        for key in ranked:
            if key in resident[bank]:continue
            pending.add((bank,key))
            if len(pending)>=budget:break
        stats["prefetch_issued_bytes"]+=len(pending)*bs
        stats["max_staging_payload_bytes"]=max(stats["max_staging_payload_bytes"],len(pending)*bs)
    out={k:stats[k] for k in ("hits","misses","demand_payload_bytes","blocking_miss_payload_bytes",
          "prefetch_used_bytes","prefetch_wasted_bytes","prefetch_issued_bytes","max_staging_payload_bytes")}
    if out["prefetch_issued_bytes"]!=out["prefetch_used_bytes"]+out["prefetch_wasted_bytes"]:
        raise AssertionError("prefetch accounting mismatch")
    out.update(status="simulated",train_records=train_records,holdout_records=len(rows)-train_records,
               total_logical_read_payload_bytes=out["demand_payload_bytes"]+out["prefetch_wasted_bytes"],
               prefetch_precision=out["prefetch_used_bytes"]/out["prefetch_issued_bytes"] if out["prefetch_issued_bytes"] else None,
               demand_coverage=out["prefetch_used_bytes"]/out["demand_payload_bytes"] if out["demand_payload_bytes"] else None,
               physical_latency_verified=False,staging_limit_bytes=staging_bytes)
    return out


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace",type=Path)
    parser.add_argument("--slots",type=int,required=True,help="hypothetical uniform slots per bank")
    parser.add_argument("--staging-mib",type=int,choices=(0,4,8,16,32,64),default=16)
    parser.add_argument("--max-experts",type=int,default=4)
    parser.add_argument("--confirm-public-fixture",required=True,action="store_true")
    args=parser.parse_args()
    from native_trace import read_trace
    if args.trace.stat().st_size>4*1024*1024:parser.error("public smoke size limit")
    with args.trace.open("rb") as stream:banks,rows=read_trace(stream,include_tokens=True)
    caps={b["bank"]:min(args.slots,len(b["layers"])*b["experts"]) for b in banks}
    results=[replay(rows,banks,caps,staging_bytes=size*1024*1024,max_experts=args.max_experts,
                    train_records=len(rows)//2) for size in (0,args.staging_mib)]
    print(json.dumps({"schema":"causal-prefetch-replay/v1","physical_inference":False,"results":results},indent=2))


if __name__=="__main__":main()
