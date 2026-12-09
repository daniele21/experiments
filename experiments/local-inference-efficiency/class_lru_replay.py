"""Approximate pinned llama.cpp ClassLRU for standard, zero-CPU-share batches.

The native cache uses a per-layer token clock, eight frequency classes and
half-life 128 tokens. Python float arithmetic and assumed slot counts are
not proof of native parity. No physical reads or memory allocation.
"""
from collections import defaultdict, OrderedDict
import math


def replay_class_lru(rows, slots):
    if type(slots) is not int or not 1 <= slots <= 65536:
        raise ValueError("invalid capacity")
    banks = {}
    clocks = defaultdict(int)
    scores = {}
    last = {}
    hits = misses = evictions = 0
    for i, row in enumerate(rows):
        bank, layer = row["bank"], row["layer"]
        token_count = row["tokens"]
        if type(token_count) is not int or token_count <= 0:
            raise ValueError("invalid token count")
        keys = tuple(dict.fromkeys((layer, e) for e in row["experts"]))
        selected = set(keys)
        if len(selected) > slots:
            return {"status": "infeasible", "batch": i, "required_slots": len(selected)}
        classes, resident = banks.setdefault(bank, ([OrderedDict() for _ in range(8)], {}))
        clock = clocks[bank, layer]
        pending = []
        # Promote all selected hits first, just as the native plan does.
        for key in keys:
            k = (bank, key)
            score = scores.get(k, 0.0) * math.exp2(-(clock - last.get(k, clock))/128.0) + 1.0
            scores[k], last[k] = score, clock
            cls = min(7, int(math.log2(score)))
            if key in resident:
                hits += 1
                del classes[resident[key]][key]
                classes[cls][key] = None
                resident[key] = cls
            else:
                misses += 1
                pending.append((key, cls))
        for key, cls in sorted(pending):
            if len(resident) == slots:
                victim, best = None, -1.0
                # One oldest eligible candidate per class; score age / 2^class.
                # On ties the native loop retains the lower-class candidate.
                for c, ordered in enumerate(classes):
                    candidate = next((k for k in ordered if k not in selected), None)
                    if candidate is None:
                        continue
                    age = clocks[bank, candidate[0]] - last[bank, candidate]
                    score = math.ldexp(float(age), -c)
                    if score > best:
                        victim, best = candidate, score
                if victim is None:
                    raise ValueError("no eligible victim")
                del classes[resident.pop(victim)][victim]
                evictions += 1
            resident[key] = cls
            classes[cls][key] = None
        clocks[bank, layer] += token_count
    if not hits + misses:
        raise ValueError("empty trace")
    return {"status": "simulated", "hits": hits, "misses": misses,
            "hit_rate": hits/(hits+misses), "evictions": evictions,
            "native_parity_verified": False}
