"""Offline slot-cache replay. No model, native process, or host admission.

Input JSONL: {"bank":0,"layer":3,"experts":[1,4,1]} in actual lookup order.
Each row is one atomic routed batch; all distinct experts must fit together.
Slots are equal-size within a bank. Capacity is slots PER bank, not bytes.
This is a screening model, not an emulation of the native cache implementation.
"""
import argparse
from collections import Counter, defaultdict, deque
import json
from pathlib import Path

MAX_BATCHES = 1_000_000
MAX_ROUTES = 65536
MAX_SLOTS = 65536


def integer(value, maximum):
    if type(value) is not int or not 0 <= value <= maximum:
        raise ValueError("invalid trace geometry")
    return value


def load_trace(path):
    batches = []
    with Path(path).open() as stream:
        for line in stream:
            if len(batches) >= MAX_BATCHES or len(line) > 1024 * 1024:
                raise ValueError("trace limit exceeded")
            row = json.loads(line)
            if not isinstance(row, dict) or set(row) != {"bank", "layer", "experts"}:
                raise ValueError("invalid trace fields")
            bank = integer(row["bank"], 65535)
            layer = integer(row["layer"], 65535)
            ids = row["experts"]
            if not isinstance(ids, list) or not 1 <= len(ids) <= MAX_ROUTES:
                raise ValueError("invalid route count")
            batches.append((bank, tuple(dict.fromkeys((layer, integer(e, 65535)) for e in ids))))
    if not batches:
        raise ValueError("empty trace")
    return batches


def replay(batches, slots, policy):
    integer(slots, MAX_SLOTS)
    if not slots or policy not in {"lru", "lfu", "belady"}:
        raise ValueError("invalid cache policy or capacity")
    residents = defaultdict(dict)
    frequency = defaultdict(Counter)
    future = defaultdict(deque)
    if policy == "belady":
        for i, (bank, keys) in enumerate(batches):
            for key in keys:
                future[bank, key].append(i)
    hits = misses = evictions = 0
    by_bank = defaultdict(Counter)
    for i, (bank, keys) in enumerate(batches):
        protected = set(keys)
        if len(protected) > slots:
            return {"status": "infeasible", "batch": i, "required_slots": len(protected)}
        resident = residents[bank]
        freq = frequency[bank]
        if policy == "belady":
            for key in keys:
                future[bank, key].popleft()
        for key in keys:
            freq[key] += 1
            if key in resident:
                hits += 1
                by_bank[bank]["hits"] += 1
                resident[key] = i
                continue
            misses += 1
            by_bank[bank]["misses"] += 1
            if len(resident) == slots:
                eligible = set(resident) - protected
                if policy == "lru":
                    victim = min(eligible, key=lambda k: (resident[k], k))
                elif policy == "lfu":
                    victim = min(eligible, key=lambda k: (freq[k], resident[k], k))
                else:
                    def next_use(k):
                        queue = future[bank, k]
                        return queue[0] if queue else len(batches)
                    victim = max(eligible, key=lambda k: (next_use(k), k))
                del resident[victim]
                evictions += 1
            resident[key] = i
    return {"status": "simulated", "hits": hits, "misses": misses,
            "hit_rate": hits / (hits + misses), "evictions": evictions,
            "banks": {str(k): dict(v) for k, v in sorted(by_bank.items())}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace")
    parser.add_argument("--slots", type=int, nargs="+", required=True)
    args = parser.parse_args()
    batches = load_trace(args.trace)
    results = [{"slots_per_bank": slots, "policy": policy, **replay(batches, slots, policy)}
               for slots in args.slots for policy in ("lru", "lfu", "belady")]
    print(json.dumps({"schema": "expert-cache-replay/v1", "batches": len(batches),
                      "physical_inference": False, "results": results}, indent=2))


if __name__ == "__main__":
    main()
