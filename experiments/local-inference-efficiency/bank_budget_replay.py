"""Offline bank-aware cache experiments: atomic routing, decayed recency,
and payload-budget allocation. Neither physical bytes nor native parity."""
import argparse
from collections import Counter, defaultdict, deque
import json
import math
from pathlib import Path

POLICIES=("lru","lfu","decay","future")
MAX_RECORDS=10000
MAX_ROUTES=100000
MAX_BANKS=64
MAX_OPTIONS=32
MAX_STATES=20000


def validate(rows, banks):
    if not isinstance(banks,list) or not 1<=len(banks)<=MAX_BANKS or not 1<=len(rows)<=MAX_RECORDS:
        raise ValueError("invalid bounded geometry")
    geometry={}
    layers={}
    for b in banks:
        i,es,payload,ls=(b[k] for k in ("bank","experts","expert_payload_bytes","layers"))
        if (type(i) is not int or i<0 or i in geometry or type(es) is not int or not 1<=es<=65536
            or type(payload) is not int or not 1<=payload<=2**40 or not isinstance(ls,list) or not ls):
            raise ValueError("invalid bank")
        if any(type(l) is not int or not 0<=l<4096 or l in layers for l in ls) or len(set(ls))!=len(ls):
            raise ValueError("invalid layer mapping")
        geometry[i]=(es,payload,len(ls)*es)
        for l in ls: layers[l]=i
    count=0
    for row in rows:
        b,l,ids,t=(row[k] for k in ("bank","layer","experts","tokens"))
        if (type(b) is not int or type(l) is not int or b not in geometry or layers.get(l)!=b
            or not isinstance(ids,list) or not ids or type(t) is not int or not 1<=t<=len(ids)
            or len(ids)%t or any(type(e) is not int or not 0<=e<geometry[b][0] for e in ids)):
            raise ValueError("invalid routing")
        count+=len(ids)
        if count>MAX_ROUTES: raise ValueError("route limit")
    return geometry


def simulate(rows, banks, capacities, policy, *, half_life=128):
    geom=validate(rows,banks)
    if (set(capacities)!=set(geom) or any(type(v) is not int or not 1<=v<=geom[b][2] for b,v in capacities.items())
        or policy not in POLICIES or type(half_life) is not int or not 1<=half_life<=65536):
        raise ValueError("invalid cache configuration")
    batches=[(r["bank"],r["layer"],r["tokens"],tuple(dict.fromkeys((r["layer"],e) for e in r["experts"]))) for r in rows]
    future=defaultdict(deque)
    if policy=="future":
        for i,(bank,_,_,keys) in enumerate(batches):
            for key in keys: future[bank,key].append(i)
    resident=defaultdict(dict)
    frequency=defaultdict(Counter)
    clock=defaultdict(int)
    scores={}
    stats=defaultdict(Counter)
    for i,(bank,layer,tokens,keys) in enumerate(batches):
        protected=set(keys)
        slots=capacities[bank]
        if len(protected)>slots:
            return {"status":"infeasible","bank":bank,"batch":i,"required_slots":len(protected)}
        res=resident[bank]
        freq=frequency[bank]
        if policy=="future":
            for key in keys: future[bank,key].popleft()
        for key in keys:
            freq[key]+=1
            if policy=="decay":
                now=clock[bank,layer]
                old,when=scores.get((bank,key),(0.0,now))
                scores[bank,key]=(old*math.exp2(-(now-when)/half_life)+1,now)
            if key in res:
                res[key]=i
                stats[bank]["hits"]+=1
                continue
            stats[bank]["misses"]+=1
            stats[bank]["logical_miss_payload_bytes"]+=geom[bank][1]
            if len(res)==slots:
                eligible=set(res)-protected
                if policy=="lru": victim=min(eligible,key=lambda k:(res[k],k))
                elif policy=="lfu": victim=min(eligible,key=lambda k:(freq[k],res[k],k))
                elif policy=="future": victim=max(eligible,key=lambda k:(future[bank,k][0] if future[bank,k] else len(batches),k))
                else:
                    def priority(k):
                        score,when=scores[bank,k]
                        age=clock[bank,k[0]]-when
                        # Continuous recency/frequency, not native ClassLRU.
                        return (score*math.exp2(-age/half_life),res[k],k)
                    victim=min(eligible,key=priority)
                del res[victim]
                stats[bank]["evictions"]+=1
            res[key]=i
        clock[bank,layer]+=tokens
    out={str(b):{k:stats[b][k] for k in ("hits","misses","evictions","logical_miss_payload_bytes")} for b in sorted(geom)}
    hits=sum(x["hits"] for x in out.values()); misses=sum(x["misses"] for x in out.values())
    return {"status":"simulated","policy":policy,"hits":hits,"misses":misses,"hit_rate":hits/(hits+misses),
            "logical_miss_payload_bytes":sum(x["logical_miss_payload_bytes"] for x in out.values()),
            "payload_budget_bytes":sum(capacities[b]*geom[b][1] for b in geom),"banks":out,
            "native_parity_verified":False}


def allocate(train,banks,options,budget,policy):
    """Multiple-choice Pareto DP; no greedy heuristic or training on holdout.
    Costs are expert payload only; not a valid native allocation request."""
    geom=validate(train,banks)
    if type(budget) is not int or budget<=0 or policy not in POLICIES or policy=="future" or set(options)!=set(geom):
        raise ValueError("invalid allocation inputs")
    states=[(0,0,{})]
    for b in sorted(geom):
        bank=next(x for x in banks if x["bank"]==b)
        local=[r for r in train if r["bank"]==b]
        if not local: raise ValueError("missing bank in training split")
        candidates=[]
        if not isinstance(options[b],list) or not 1<=len(options[b])<=MAX_OPTIONS:
            raise ValueError("invalid options")
        for cap in sorted(set(options[b])):
            if type(cap) is not int or not 1<=cap<=geom[b][2]:
                raise ValueError("invalid capacity option")
            result=simulate(local,[bank],{b:cap},policy)
            if result["status"]=="simulated":
                candidates.append((cap*geom[b][1],result["logical_miss_payload_bytes"],cap))
        if not candidates: return {"status":"infeasible"}
        expanded={}
        for used,miss,plan in states:
            for cost,loss,cap in candidates:
                if used+cost>budget: continue
                total=used+cost
                row=(miss+loss,{**plan,b:cap})
                old=expanded.get(total)
                if old is None or row[0]<old[0]: expanded[total]=row
        states=[]
        best=None
        for used,(loss,plan) in sorted(expanded.items()):
            if best is None or loss<best:
                states.append((used,loss,plan));best=loss
        if not states:return {"status":"infeasible"}
        if len(states)>MAX_STATES:raise ValueError("allocation frontier limit")
    used,miss,plan=min(states,key=lambda x:(x[1],x[0]))
    return {"status":"simulated","capacities":plan,"payload_budget_bytes":used,
            "training_logical_miss_payload_bytes":miss,"native_admission_authorized":False}


def compare_holdout(rows,banks,baseline,options,budget,policy,split):
    """Cold-start both halves; never optimize using held-out routes."""
    geom=validate(rows,banks)
    if type(split) is not int or not 0<split<len(rows):
        raise ValueError("invalid split")
    train,test=rows[:split],rows[split:]
    baseline_train=simulate(train,banks,baseline,policy)
    if baseline_train["status"]!="simulated" or baseline_train["payload_budget_bytes"]>budget:
        raise ValueError("baseline exceeds budget or is infeasible")
    plan=allocate(train,banks,options,budget,policy)
    if plan["status"]!="simulated":return plan
    return {"status":"simulated","training_records":len(train),"holdout_records":len(test),
            "allocation":plan,"baseline_holdout":simulate(test,banks,baseline,policy),
            "candidate_holdout":simulate(test,banks,plan["capacities"],policy),
            "cold_start_each_split":True,"physical_inference":False}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace",type=Path,help="local explicitly opted-in public MCT1")
    parser.add_argument("--geometry",type=Path,required=True,help="verified native bank geometry JSON")
    parser.add_argument("--policy",choices=("lru","lfu","decay"),default="decay")
    parser.add_argument("--confirm-public-fixture",action="store_true",required=True)
    args=parser.parse_args()
    from native_trace import read_trace
    from bank_geometry import match_trace
    if args.trace.stat().st_size>4*1024*1024 or args.geometry.stat().st_size>1024*1024:
        parser.error("bounded public smoke inputs only")
    with args.trace.open("rb") as stream:banks,rows=read_trace(stream,include_tokens=True)
    geometry=match_trace(banks,json.loads(args.geometry.read_text()))
    if geometry is None:parser.error("native bank geometry mismatch")
    baseline={b["bank"]:b["slots"] for b in geometry}
    options={}
    for b in banks:
        i=b["bank"];s=baseline[i];maximum=len(b["layers"])*b["experts"]
        options[i]=sorted({max(1,min(maximum,s*n//4)) for n in (1,2,3,4,5,6,8)})
    budget=sum(b["slots"]*b["expert_payload_bytes"] for b in geometry)
    print(json.dumps(compare_holdout(rows,banks,baseline,options,budget,args.policy,len(rows)//2),indent=2))


if __name__=="__main__":main()
