"""Extended Advanced v2 coding cases, ids adv2-code-17 .. adv2-code-32.

Trusted, repository-authored reference functions with fixed input vectors.
Every reference is self-contained (imports inside the function) so its source
can be shipped as the ``reference`` field, never mutates its arguments, and
returns JSON-compatible values. Seeded vectors are generated once at
authoring time. Model-generated code is never executed by this script.
"""

from __future__ import annotations

import inspect
import random

OFFSET = 16


def token_bucket(capacity, interval, requests):
    tokens = capacity
    last = 0
    accepted, rejected = [], []
    for ident, t, cost in requests:
        tokens = min(capacity, tokens + t // interval - last // interval)
        last = t
        if cost <= tokens:
            tokens -= cost
            accepted.append(ident)
        else:
            rejected.append(ident)
    return {"accepted": accepted, "rejected": rejected, "tokens": tokens}


def layered_config(layers):
    config, locked, blocked = {}, set(), []
    for layer in layers:
        for key in sorted(layer["values"]):
            if key in locked:
                blocked.append(f"{layer['name']}:{key}")
            elif layer["values"][key] is None:
                config.pop(key, None)
            else:
                config[key] = layer["values"][key]
        locked |= set(layer["locks"])
    return {"config": config, "blocked": blocked}


def competition_ranking(submissions):
    best = {}
    for team, minute, score, disqualified in submissions:
        if disqualified:
            continue
        if (
            team not in best
            or score > best[team][0]
            or (score == best[team][0] and minute < best[team][1])
        ):
            best[team] = (score, minute)
    order = sorted(best, key=lambda t: (-best[t][0], best[t][1], t))
    out = []
    for i, team in enumerate(order):
        if i and best[team] == best[order[i - 1]]:
            rank = out[-1][2]
        else:
            rank = i + 1
        out.append([team, best[team][0], rank])
    return out


def conflict_knapsack(items, capacity, conflicts, requires):
    best = None
    n = len(items)
    for mask in range(1 << n):
        chosen = [items[i] for i in range(n) if mask >> i & 1]
        names = sorted(name for name, _, _ in chosen)
        picked = set(names)
        if sum(w for _, w, _ in chosen) > capacity:
            continue
        if any(a in picked and b in picked for a, b in conflicts):
            continue
        if any(a in picked and b not in picked for a, b in requires):
            continue
        key = (-sum(v for _, _, v in chosen), len(names), names)
        if best is None or key < best:
            best = key
    return {"value": -best[0], "items": best[2]}


def lru_trace(capacity, accesses):
    cache = []
    misses = 0
    evicted = []
    for key in accesses:
        if key in cache:
            cache.remove(key)
            cache.append(key)
            continue
        misses += 1
        if capacity == 0:
            continue
        if len(cache) == capacity:
            evicted.append(cache.pop(0))
        cache.append(key)
    return {"misses": misses, "evicted": evicted}


def business_days(start, end, holidays):
    from datetime import date, timedelta

    a, b = date.fromisoformat(start), date.fromisoformat(end)
    off = {date.fromisoformat(h) for h in holidays}
    count = 0
    day = a
    while day <= b:
        if day.weekday() < 5 and day not in off:
            count += 1
        day += timedelta(days=1)
    return count


def compare_versions(a, b):
    def parse(v):
        core, sep, pre = v.partition("-")
        return [int(x) for x in core.split(".")], pre.split(".") if sep else None

    (ca, pa), (cb, pb) = parse(a), parse(b)
    width = max(len(ca), len(cb))
    ca, cb = ca + [0] * (width - len(ca)), cb + [0] * (width - len(cb))
    if ca != cb:
        return -1 if ca < cb else 1
    if pa is None or pb is None:
        return (pa is None) - (pb is None)
    for x, y in zip(pa, pb):
        if x.isdigit() and y.isdigit():
            kx, ky = (0, int(x), ""), (0, int(y), "")
        else:
            kx = (0, int(x), "") if x.isdigit() else (1, 0, x)
            ky = (0, int(y), "") if y.isdigit() else (1, 0, y)
        if kx != ky:
            return -1 if kx < ky else 1
    return (len(pa) > len(pb)) - (len(pa) < len(pb))


def sheet_eval(cells):
    import re

    memo = {}
    visiting = set()

    def value(name):
        if name in memo:
            return memo[name]
        if name not in cells or name in visiting:
            return None
        raw = cells[name]
        if isinstance(raw, int):
            memo[name] = raw
            return raw
        visiting.add(name)
        tokens = re.findall(r"[+-]|[A-Z]+[0-9]+|[0-9]+", raw[1:])
        total, sign, ok = 0, 1, True
        for tok in tokens:
            if tok in "+-":
                sign = 1 if tok == "+" else -1
                continue
            v = int(tok) if tok.isdigit() else value(tok)
            if v is None:
                ok = False
            else:
                total += sign * v
        visiting.discard(name)
        memo[name] = total if ok else None
        return memo[name]

    return {name: value(name) for name in cells}


def latest_by_instant(records):
    from datetime import datetime

    best = {}
    for rid, stamp, value in records:
        instant = datetime.fromisoformat(stamp)
        if rid not in best or instant >= best[rid][0]:
            best[rid] = (instant, value)
    return [[rid, best[rid][1]] for rid in sorted(best)]


def monthly_dates(start, n):
    import calendar
    from datetime import date

    first = date.fromisoformat(start)
    out = []
    for k in range(n):
        y, m = divmod(first.month - 1 + k, 12)
        y, m = first.year + y, m + 1
        out.append(date(y, m, min(first.day, calendar.monthrange(y, m)[1])).isoformat())
    return out


def undo_editor(ops):
    text = ""
    undo, redo = [], []
    for op in ops:
        kind = op[0]
        if kind == "type":
            if op[1]:
                undo.append(text)
                redo = []
                text += op[1]
        elif kind == "delete":
            k = min(op[1], len(text))
            if k > 0:
                undo.append(text)
                redo = []
                text = text[: len(text) - k]
        elif kind == "undo" and undo:
            redo.append(text)
            text = undo.pop()
        elif kind == "redo" and redo:
            undo.append(text)
            text = redo.pop()
    return text


def min_assignment(cost):
    from itertools import permutations

    n = len(cost)
    best = None
    for perm in permutations(range(n)):
        total = sum(cost[i][perm[i]] for i in range(n))
        if best is None or total < best[0]:
            best = (total, list(perm))
    return [best[0], best[1]]


def fifo_lots(events):
    lots = []
    cogs = 0
    rejected = []
    for i, event in enumerate(events):
        if event[0] == "buy":
            lots.append([event[1], event[2]])
            continue
        qty = event[1]
        if qty > sum(lot[0] for lot in lots):
            rejected.append(i)
            continue
        while qty:
            take = min(qty, lots[0][0])
            cogs += take * lots[0][1]
            lots[0][0] -= take
            qty -= take
            if lots[0][0] == 0:
                lots.pop(0)
    return {"cogs": cogs, "remaining": lots, "rejected": rejected}


def effective_price(prices, queries):
    table = {}
    for sku, day, price in prices:
        table[(sku, day)] = price
    out = []
    for sku, day in queries:
        dates = [d for s, d in table if s == sku and d <= day]
        out.append(table[(sku, max(dates))] if dates else None)
    return out


def weighted_tardiness(jobs):
    from itertools import permutations

    best = None
    for order in permutations(sorted(jobs, key=lambda j: j[0])):
        t = 0
        total = 0
        for _, duration, due, weight in order:
            t += duration
            total += weight * max(0, t - due)
        if best is None or total < best[0]:
            best = (total, [j[0] for j in order])
    return [best[0], best[1]]


def best_conversion(rates, src, dst):
    from fractions import Fraction

    if src == dst:
        return "1/1"
    adj = {}
    for a, b, r in rates:
        adj.setdefault(a, []).append((b, Fraction(r)))
    best = None

    def walk(node, acc, seen):
        nonlocal best
        if node == dst:
            if best is None or acc > best:
                best = acc
            return
        for nxt, r in adj.get(node, []):
            if nxt not in seen:
                seen.add(nxt)
                walk(nxt, acc * r, seen)
                seen.discard(nxt)

    walk(src, Fraction(1), {src})
    return None if best is None else f"{best.numerator}/{best.denominator}"


# Flawed implementations quoted in the repair prompts (verified to fail many tests).
BUGGY = {
    "lru-eviction-repair": (
        "def solve(capacity, accesses):\n"
        "    cache, misses, evicted = [], 0, []\n"
        "    for k in accesses:\n"
        "        if k in cache:\n"
        "            continue\n"
        "        misses += 1\n"
        "        if capacity == 0:\n"
        "            continue\n"
        "        if len(cache) == capacity:\n"
        "            evicted.append(cache.pop(0))\n"
        "        cache.append(k)\n"
        "    return {'misses': misses, 'evicted': evicted}"
    ),
    "business-day-repair": (
        "def solve(start, end, holidays):\n"
        "    from datetime import date, timedelta\n"
        "    a, b = date.fromisoformat(start), date.fromisoformat(end)\n"
        "    n = sum((a + timedelta(i)).weekday() < 5 for i in range((b - a).days))\n"
        "    return max(0, n - len(holidays))"
    ),
    "version-precedence-repair": (
        "def solve(a, b):\n"
        "    pa = [int(x) for x in a.split('-')[0].split('.')]\n"
        "    pb = [int(x) for x in b.split('-')[0].split('.')]\n"
        "    return (pa > pb) - (pa < pb)"
    ),
    "latest-instant-repair": (
        "def solve(records):\n"
        "    latest = {}\n"
        "    for rid, ts, value in sorted(records, key=lambda r: r[1]):\n"
        "        latest[rid] = value\n"
        "    return sorted([k, v] for k, v in latest.items())"
    ),
    "month-end-recurrence-repair": (
        "def solve(start, n):\n"
        "    import calendar\n"
        "    from datetime import date\n"
        "    d = date.fromisoformat(start)\n"
        "    out = []\n"
        "    for _ in range(n):\n"
        "        out.append(d.isoformat())\n"
        "        y, m = d.year + d.month // 12, d.month % 12 + 1\n"
        "        d = date(y, m, min(d.day, calendar.monthrange(y, m)[1]))\n"
        "    return out"
    ),
}


def _repair(text, family):
    return f"{text} Repair the flawed function:\n{BUGGY[family]}"


def coding_cases_ext():
    rng = random.Random(20261225)

    def layer(name, values, locks=()):
        return {"name": name, "values": dict(values), "locks": list(locks)}

    def iso(d):
        return d.isoformat()

    from datetime import date, timedelta

    rows = [
        (
            "token-bucket",
            "hard",
            token_bucket,
            "solve(capacity,interval,requests) simulates a token bucket that holds at most capacity tokens and is full at t=0. At every positive integer multiple of interval (interval>0) one token is added unless full; tokens added at time t are usable by requests at t. requests is a list of [id,t,cost] with nondecreasing integer t>=0 and integer cost>=0. Accept a request if tokens>=cost and subtract cost; otherwise reject it without consuming tokens. Return {'accepted':ids in order,'rejected':ids in order,'tokens':tokens after the last request (capacity if none)}. Do not mutate inputs.",
            [
                [3, 2, []],
                [0, 1, [["a", 0, 0], ["b", 0, 1]]],
                [2, 5, [["a", 0, 3], ["b", 0, 2]]],
                [2, 3, [["a", 0, 2], ["b", 2, 1], ["c", 3, 1]]],
                [5, 1, [["a", 0, 5], ["b", 100, 5], ["c", 100, 1]]],
                [4, 3, [["a", 0, 4], ["b", 5, 1], ["c", 6, 2], ["d", 6, 1]]],
                [3, 4, [["a", 1, 3], ["b", 3, 1], ["c", 4, 1], ["d", 8, 2], ["e", 8, 0]]],
                [1, 2, [["a", 0, 1], ["b", 1, 1], ["c", 2, 1], ["d", 2, 1], ["e", 4, 1]]],
            ]
            + [
                [
                    rng.randrange(1, 6),
                    rng.randrange(1, 5),
                    [
                        [f"r{i}", t, rng.randrange(0, 4)]
                        for i, t in enumerate(sorted(rng.randrange(0, 20) for _ in range(10)))
                    ],
                ]
                for _ in range(5)
            ],
        ),
        (
            "locked-config-layers",
            "challenge",
            layered_config,
            "solve(layers) applies configuration layers in list order, lowest to highest precedence. Each layer is {'name':str,'values':dict,'locks':list of keys}. For each key of a layer's values: if an earlier layer locked that key, ignore the change and record 'name:key'; otherwise a None value unsets the key (no-op if absent) and any other value sets it. Only after a layer's values are applied do its locks take effect; they freeze the key, set or unset, for all later layers. Return {'config':dict of keys currently set,'blocked':list of 'name:key' in layer order, keys alphabetical within a layer}. Do not mutate inputs.",
            [
                [[]],
                [[layer("d", {"a": 1, "b": None})]],
                [[layer("d", {"a": 1}), layer("u", {"a": None})]],
                [[layer("d", {"a": 1}, ["a"]), layer("u", {"a": 2})]],
                [[layer("d", {}, ["x"]), layer("t", {"x": "on"}), layer("u", {"x": None})]],
                [[layer("d", {"a": 1}), layer("o", {"a": 2}, ["a"]), layer("t", {"a": 3}, ["a"])]],
                [
                    [
                        layer("d", {"b": 1, "a": 1}),
                        layer("o", {}, ["b", "a"]),
                        layer("u", {"b": 2, "a": 2, "c": 3}),
                    ]
                ],
                [[layer("d", {"t": "x"}), layer("o", {"t": None}, ["t"]), layer("u", {"t": "y"})]],
                [[layer("d", {"f": False}), layer("u", {"f": True}, ["f"])]],
                [
                    [
                        layer("a", {"k": 0}),
                        layer("b", {"k": 0}, ["z"]),
                        layer("c", {"z": 1, "k": None}),
                    ]
                ],
            ]
            + [
                [
                    [
                        layer(
                            f"L{j}",
                            {
                                k: rng.choice([None, 1, 2, "s"])
                                for k in rng.sample("abcd", rng.randrange(0, 4))
                            },
                            rng.sample("abcd", rng.randrange(0, 2)),
                        )
                        for j in range(4)
                    ]
                ]
                for _ in range(4)
            ],
        ),
        (
            "competition-ranking",
            "hard",
            competition_ranking,
            "solve(submissions) ranks teams from [team,minute,score,disqualified] records (list order is arbitrary). Ignore disqualified records; a team with no valid record is omitted. A team's best is its highest valid score, and its time is the earliest minute among its valid records with that score. Order by best descending, then time ascending; teams equal on both share the same rank (standard competition ranking 1,2,2,4) and are listed alphabetically. Return a list of [team,best,rank]. Do not mutate inputs.",
            [
                [[]],
                [[["a", 1, 50, True]]],
                [[["a", 3, 10, False]]],
                [[["b", 5, 9, False], ["a", 5, 9, False]]],
                [[["a", 9, 7, False], ["a", 2, 7, False], ["b", 4, 7, False]]],
                [[["a", 1, 5, False], ["b", 1, 5, False], ["c", 2, 5, False], ["d", 0, 4, False]]],
                [[["a", 1, 9, True], ["a", 2, 3, False], ["b", 3, 4, False]]],
                [[["x", 4, 6, False], ["y", 4, 6, False], ["z", 4, 6, False]]],
                [[["a", 5, 8, False], ["b", 2, 8, False], ["a", 1, 8, True], ["c", 2, 8, False]]],
            ]
            + [
                [
                    [
                        [
                            rng.choice("pqrst"),
                            rng.randrange(0, 10),
                            rng.randrange(0, 6),
                            rng.random() < 0.2,
                        ]
                        for _ in range(10)
                    ]
                ]
                for _ in range(5)
            ],
        ),
        (
            "conflict-knapsack",
            "challenge",
            conflict_knapsack,
            "solve(items,capacity,conflicts,requires) picks a subset of items [[name,weight,value]] (unique names, nonnegative integers) with total weight <= capacity. conflicts is a list of [a,b]: a and b cannot both be picked. requires is a list of [a,b]: picking a requires picking b (not transitive by itself, but every pair must hold). Maximise total value; break ties by fewer items, then by the lexicographically smallest sorted name list. The empty set is always allowed. Return {'value':int,'items':sorted names}. Do not mutate inputs.",
            [
                [[], 5, [], []],
                [[["a", 3, 4]], 2, [], []],
                [[["a", 0, 0], ["b", 0, 0]], 0, [], []],
                [[["a", 2, 5], ["b", 2, 5]], 4, [["a", "b"]], []],
                [[["a", 2, 6], ["b", 3, 1]], 4, [], [["a", "b"]]],
                [[["a", 1, 3], ["b", 1, 3], ["c", 2, 6]], 2, [], []],
                [[["c", 1, 2], ["b", 1, 2], ["a", 2, 2]], 2, [], []],
                [
                    [["a", 1, 5], ["b", 1, 1], ["c", 1, 1]],
                    3,
                    [["b", "c"]],
                    [["a", "b"], ["a", "c"]],
                ],
                [
                    [
                        ["A", 5, 10],
                        ["B", 4, 7],
                        ["C", 6, 12],
                        ["D", 3, 5],
                        ["E", 7, 13],
                        ["F", 2, 3],
                        ["G", 8, 15],
                    ],
                    20,
                    [["A", "C"], ["G", "D"]],
                    [["E", "B"]],
                ],
            ]
            + [
                [
                    [[n, rng.randrange(1, 8), rng.randrange(0, 12)] for n in "abcdefghij"],
                    rng.randrange(8, 25),
                    [list(rng.sample("abcdefghij", 2)) for _ in range(3)],
                    [list(rng.sample("abcdefghij", 2)) for _ in range(2)],
                ]
                for _ in range(4)
            ],
        ),
        (
            "lru-eviction-repair",
            "medium",
            lru_trace,
            _repair(
                "solve(capacity,accesses) simulates a least-recently-used cache that starts empty (capacity>=0). A hit refreshes the key's recency. On a miss, if capacity is 0 nothing is stored; otherwise, if the cache is full, first evict the least recently used key, then store the new key. Keys are strings or integers. Return {'misses':int,'evicted':list of evicted keys in order}. Do not mutate inputs.",
                "lru-eviction-repair",
            ),
            [
                [2, []],
                [0, ["a", "a"]],
                [1, ["a", "a", "b", "a"]],
                [2, ["a", "b", "a", "c", "a"]],
                [2, ["a", "b", "a", "c", "b"]],
                [3, [2, 3, 2, 1, 5, 2, 4, 5, 3, 2, 5, 2, 1, 3]],
                [3, ["a", "b", "c", "a", "d", "b"]],
                [2, [1, "1", 1, 2, "1"]],
                [4, ["x", "y", "z", "x", "w", "v", "y"]],
            ]
            + [[rng.randrange(1, 4), [rng.choice("abcde") for _ in range(14)]] for _ in range(5)],
        ),
        (
            "business-day-repair",
            "hard",
            business_days,
            _repair(
                "solve(start,end,holidays) counts business days d with start <= d <= end (both inclusive), where a business day is Monday-Friday and not in holidays. Dates are ISO 'YYYY-MM-DD' strings; holidays may repeat, fall on weekends or lie outside the range (none of those reduce the count). Return 0 when start > end. Do not mutate inputs.",
                "business-day-repair",
            ),
            [
                ["2027-03-01", "2027-03-01", []],
                ["2027-03-06", "2027-03-07", []],
                ["2027-03-05", "2027-03-01", []],
                ["2027-03-01", "2027-03-05", ["2027-03-03", "2027-03-03"]],
                ["2027-03-01", "2027-03-07", ["2027-03-06"]],
                [
                    "2027-03-03",
                    "2027-03-30",
                    ["2027-03-08", "2027-03-19", "2027-03-27", "2027-03-29"],
                ],
                ["2027-03-01", "2027-03-12", ["2027-02-26", "2027-03-12"]],
                ["2028-02-25", "2028-03-03", ["2028-02-29"]],
                ["2026-12-24", "2027-01-04", ["2026-12-25", "2027-01-01", "2026-12-26"]],
            ]
            + [
                [
                    iso(base),
                    iso(base + timedelta(rng.randrange(0, 40))),
                    [iso(base + timedelta(rng.randrange(-5, 45))) for _ in range(4)],
                ]
                for base in [date(2027, 1, 1) + timedelta(rng.randrange(0, 300)) for _ in range(4)]
            ],
        ),
        (
            "version-precedence-repair",
            "hard",
            compare_versions,
            _repair(
                "solve(a,b) compares two version strings and returns -1, 0 or 1. A version is CORE or CORE-PRE. CORE is one or more dot-separated decimal integers compared numerically; missing trailing components count as 0 (1.2 equals 1.2.0, 1.02 equals 1.2). PRE is one or more dot-separated identifiers of ASCII letters and digits. A version with PRE is lower than the same CORE without PRE. PRE lists compare left to right: two all-digit identifiers numerically; an all-digit identifier is lower than one containing a letter; otherwise ASCII string order. If all compared identifiers are equal, the shorter PRE list is lower.",
                "version-precedence-repair",
            ),
            [
                ["1.0", "1"],
                ["1.2", "1.10"],
                ["1.0.0-alpha", "1.0.0"],
                ["1.0.0", "1.0.0-rc.1"],
                ["1.0.0-alpha", "1.0.0-alpha.1"],
                ["1.0.0-alpha.beta", "1.0.0-alpha.1"],
                ["1.0.0-rc.2", "1.0.0-rc.10"],
                ["1.0.0-Beta", "1.0.0-alpha"],
                ["2.0-rc.1", "2.0.0-rc.1"],
                ["1.02.0", "1.2"],
                ["0.9.9", "1.0.0-alpha"],
                ["3.1.0-1", "3.1.0-01"],
                ["1.0.0-x.7", "1.0.0-x.7"],
                ["1.0.0-alpha", "1.0.0-alpha1"],
            ],
        ),
        (
            "sheet-evaluation",
            "challenge",
            sheet_eval,
            "solve(cells) evaluates a spreadsheet given as a dict from cell name (uppercase letters then digits, e.g. 'A1') to either an integer or a formula string '=' followed by terms joined by '+' or '-', with optional spaces; a term is a non-negative integer literal or a cell name. A cell's value is None if its formula references an undefined cell, is part of a reference cycle (including self-reference), or depends directly or transitively on a None cell; otherwise it is the integer result. Return a dict with every input cell mapped to its value. Do not mutate inputs.",
            [
                [{}],
                [{"A1": 5}],
                [{"A1": "=2+3-10"}],
                [{"A1": "=B1 + 1", "B1": 4}],
                [{"A1": "=A1"}],
                [{"A1": "=B1", "B1": "=A1", "C1": 3}],
                [{"A1": "=Z9+1"}],
                [{"A1": "=B1+C1", "B1": "=C1", "C1": "=B1", "D1": "=E1-2", "E1": 10}],
                [{"A1": "=B1-B1", "B1": "=C1 - 5 + 1", "C1": 2}],
                [{"AA10": "=AB2+AB2+7", "AB2": "=0-4"}],
                [{"X1": "=Y1", "Y1": "=Z1", "Z1": "=W1", "W1": 1, "V1": "=X1+Q1"}],
                [{"A1": "=B1+C1", "B1": "=D1", "C1": "=D1", "D1": "=12-20"}],
                [{"A1": -3, "B1": "=A1-A1-A1", "C1": "=B1+D1", "D1": "=C1"}],
            ],
        ),
        (
            "latest-instant-repair",
            "medium",
            latest_by_instant,
            _repair(
                "solve(records) keeps, for each id, the value of its latest record. records is a list of [id,timestamp,value] where timestamp is 'YYYY-MM-DDTHH:MM:SS+HH:MM' or '...-HH:MM' (UTC offsets differ). Compare timestamps as absolute instants; if two records of an id have the same instant, the one later in the list wins. Return [[id,value]] sorted by id. Do not mutate inputs.",
                "latest-instant-repair",
            ),
            [
                [[]],
                [[["a", "2027-01-01T10:00:00+00:00", "x"]]],
                [
                    [
                        ["a", "2027-01-01T10:00:00+02:00", "x"],
                        ["a", "2027-01-01T09:00:00+00:00", "y"],
                    ]
                ],
                [
                    [
                        ["a", "2027-01-01T12:00:00+05:00", "new"],
                        ["a", "2027-01-01T08:00:00+00:00", "old"],
                    ]
                ],
                [
                    [
                        ["a", "2027-01-01T10:00:00+01:00", "x"],
                        ["a", "2027-01-01T09:00:00+00:00", "y"],
                    ]
                ],
                [
                    [
                        ["a", "2027-01-01T09:00:00+00:00", "y"],
                        ["a", "2027-01-01T10:00:00+01:00", "x"],
                    ]
                ],
                [
                    [
                        ["b", "2027-03-01T00:30:00+01:00", "p"],
                        ["b", "2027-02-28T23:45:00+00:00", "q"],
                    ]
                ],
                [
                    [
                        ["z", "2027-01-01T00:00:00-08:00", "late"],
                        ["z", "2027-01-01T07:00:00+00:00", "early"],
                    ]
                ],
                [
                    [
                        ["b", "2027-01-01T00:00:00+00:00", "1"],
                        ["a", "2027-01-01T00:00:00+00:00", "2"],
                    ]
                ],
            ]
            + [
                [
                    [
                        [
                            rng.choice("abc"),
                            (
                                f"2027-01-01T{rng.randrange(0, 24):02d}:{rng.choice(['00', '30'])}:00"
                                f"{rng.choice(['+', '-'])}{rng.randrange(0, 6):02d}:00"
                            ),
                            str(i),
                        ]
                        for i in range(8)
                    ]
                ]
                for _ in range(4)
            ],
        ),
        (
            "month-end-recurrence-repair",
            "hard",
            monthly_dates,
            _repair(
                "solve(start,n) returns the first n dates of a monthly recurrence as ISO strings. The k-th date (k=0..n-1) is k calendar months after start, on start's day of month clamped to the last day of that month; clamping never changes the anchor day used for later months (Jan 31 -> Feb 28 -> Mar 31). Leap years follow the Gregorian calendar. n=0 returns [].",
                "month-end-recurrence-repair",
            ),
            [
                ["2027-01-15", 0],
                ["2027-01-15", 3],
                ["2027-01-31", 4],
                ["2027-01-30", 3],
                ["2028-01-30", 3],
                ["2027-08-31", 5],
                ["2027-11-30", 4],
                ["2027-12-31", 4],
                ["2099-12-29", 4],
                ["2027-05-31", 3],
            ]
            + [
                [f"{rng.randrange(2025, 2031)}-{m:02d}-{d}", rng.randrange(3, 15)]
                for m, d in ((1, 29), (1, 30), (3, 31), (10, 31))
            ],
        ),
        (
            "undo-redo-editor",
            "hard",
            undo_editor,
            "solve(ops) returns the final text of an editor that starts empty. ops: ['type',s] appends s; ['delete',k] removes the last min(k,len(text)) characters; ['undo'] restores the text before the most recent recorded edit not yet undone; ['redo'] reapplies the most recently undone edit. A type of '' or a delete that removes 0 characters is a no-op that is not recorded. Every recorded edit (type/delete) clears the redo history; undo/redo with nothing to undo/redo do nothing. Do not mutate inputs.",
            [
                [[]],
                [[["undo"], ["redo"]]],
                [[["type", "ab"], ["type", "c"], ["undo"]]],
                [[["type", "ab"], ["undo"], ["redo"], ["redo"]]],
                [[["type", "abc"], ["delete", 5], ["undo"]]],
                [[["type", "ab"], ["undo"], ["type", "x"], ["redo"]]],
                [[["type", "ab"], ["undo"], ["delete", 1], ["redo"]]],
                [[["type", "ab"], ["undo"], ["type", ""], ["redo"]]],
                [[["type", "a"], ["type", "b"], ["undo"], ["undo"], ["undo"], ["redo"]]],
                [[["type", "hello"], ["delete", 2], ["type", "p!"], ["undo"], ["undo"], ["redo"]]],
            ]
            + [
                [
                    [
                        rng.choice(
                            [
                                ["type", rng.choice(["", "a", "bc", "xyz"])],
                                ["delete", rng.randrange(0, 4)],
                                ["undo"],
                                ["redo"],
                            ]
                        )
                        for _ in range(14)
                    ]
                ]
                for _ in range(4)
            ],
        ),
        (
            "assignment-search",
            "hard",
            min_assignment,
            "solve(cost) receives an n x n integer matrix (0 <= n <= 7) where cost[i][j] is the cost of worker i doing task j. Assign each worker a distinct task minimising total cost. Return [min_total, assignment] where assignment[i] is worker i's task; if several assignments are optimal return the lexicographically smallest assignment list. n=0 returns [0, []]. Do not mutate inputs.",
            [
                [[]],
                [[[7]]],
                [[[1, 2], [3, 4]]],
                [[[1, 1], [1, 1]]],
                [[[4, 1, 3], [2, 0, 5], [3, 2, 2]]],
                [[[0, 5, 5], [5, 0, 5], [5, 5, 0]]],
                [[[2, 2, 9], [2, 2, 9], [9, 9, 1]]],
                [[[-3, 4], [4, -3]]],
            ]
            + [
                [[[rng.randrange(0, 10) for _ in range(n)] for _ in range(n)]]
                for n in (4, 5, 5, 6, 7)
            ],
        ),
        (
            "fifo-cost-basis",
            "hard",
            fifo_lots,
            "solve(events) tracks inventory lots in order. ['buy',qty,unit_cost] adds a lot (qty>=1). ['sell',qty] (qty>=1) consumes units from the oldest lots first; if qty exceeds total units held, the whole sell is rejected and changes nothing. Return {'cogs':sum of unit_cost over all units sold,'remaining':[[qty,unit_cost],...] oldest first with empty lots removed,'rejected':indices of rejected sell events}. Do not mutate inputs.",
            [
                [[]],
                [[["sell", 1]]],
                [[["buy", 5, 10], ["sell", 5]]],
                [[["buy", 2, 10], ["buy", 3, 20], ["sell", 4]]],
                [[["buy", 2, 10], ["sell", 3], ["sell", 2]]],
                [[["buy", 1, 7], ["buy", 1, 7], ["sell", 1]]],
                [[["buy", 3, 5], ["sell", 1], ["buy", 2, 1], ["sell", 3], ["sell", 2]]],
                [[["buy", 4, 0], ["sell", 2], ["buy", 1, 9]]],
            ]
            + [
                [
                    [
                        ["buy", rng.randrange(1, 6), rng.randrange(1, 20)]
                        if rng.random() < 0.5
                        else ["sell", rng.randrange(1, 8)]
                        for _ in range(10)
                    ]
                ]
                for _ in range(5)
            ],
        ),
        (
            "effective-dated-price",
            "medium",
            effective_price,
            "solve(prices,queries) looks up effective-dated prices. prices is a list of [sku,effective_date,price] with ISO 'YYYY-MM-DD' dates; when the same sku and effective_date appear more than once, the later entry in the list supersedes the earlier. For each query [sku,date] return the price whose effective_date is the latest one <= date (effective from that day inclusive), or None if there is none. Return the list of answers in query order. Do not mutate inputs.",
            [
                [[], []],
                [[], [["a", "2027-01-01"]]],
                [
                    [["a", "2027-01-10", 5]],
                    [["a", "2027-01-09"], ["a", "2027-01-10"], ["a", "2030-01-01"]],
                ],
                [[["a", "2027-01-10", 5], ["a", "2027-01-10", 7]], [["a", "2027-01-10"]]],
                [
                    [["a", "2027-02-01", 9], ["a", "2027-01-01", 4]],
                    [["a", "2027-01-31"], ["a", "2027-02-01"]],
                ],
                [[["a", "2027-01-01", 3]], [["b", "2027-06-01"]]],
                [
                    [["a", "2027-01-01", 3], ["b", "2027-01-05", 8]],
                    [["b", "2027-01-04"], ["a", "2027-01-05"]],
                ],
                [
                    [["a", "2026-12-31", 0], ["a", "2027-01-01", 2], ["a", "2026-12-31", 1]],
                    [["a", "2026-12-31"]],
                ],
            ]
            + [
                [
                    [
                        [
                            rng.choice("xy"),
                            f"2027-0{rng.randrange(1, 4)}-{rng.choice(['01', '15'])}",
                            rng.randrange(1, 50),
                        ]
                        for _ in range(7)
                    ],
                    [
                        [
                            rng.choice("xxyyz"),
                            f"2027-0{rng.randrange(1, 5)}-{rng.randrange(1, 29):02d}",
                        ]
                        for _ in range(5)
                    ],
                ]
                for _ in range(5)
            ],
        ),
        (
            "weighted-tardiness",
            "challenge",
            weighted_tardiness,
            "solve(jobs) sequences jobs [[id,duration,due,weight]] (unique string ids, at most 7 jobs, positive duration and weight, integer due) on one machine starting at time 0 with no idle time. A job's tardiness is max(0, completion - due). Minimise the sum of weight*tardiness. Return [min_total, order of ids]; if several orders are optimal return the lexicographically smallest list of ids. No jobs returns [0, []]. Do not mutate inputs.",
            [
                [[]],
                [[["a", 3, 1, 2]]],
                [[["b", 1, 10, 1], ["a", 1, 10, 1]]],
                [[["a", 4, 4, 1], ["b", 1, 1, 5]]],
                [[["a", 2, 2, 1], ["b", 2, 2, 1]]],
                [[["x", 3, 3, 1], ["y", 2, 6, 4], ["z", 1, 2, 3]]],
                [[["a", 5, 0, 1], ["b", 5, 0, 2], ["c", 5, 0, 3]]],
                [[["p", 2, -1, 1], ["q", 1, 100, 9]]],
            ]
            + [
                [
                    [
                        [
                            chr(97 + i),
                            rng.randrange(1, 6),
                            rng.randrange(0, 15),
                            rng.randrange(1, 5),
                        ]
                        for i in range(n)
                    ]
                ]
                for n in (4, 5, 6, 6, 7)
            ],
        ),
        (
            "best-conversion-path",
            "challenge",
            best_conversion,
            "solve(rates,src,dst) finds the best conversion factor from currency src to dst. rates is a list of directed [from,to,'p/q'] edges with positive integer p and q (parallel edges allowed). A path multiplies its edge rates and must not repeat a currency. Return the maximum product over all such paths as an exact reduced string 'a/b' (denominator 1 written as '/1'), '1/1' if src == dst, or None if dst is unreachable. Use exact arithmetic, not floats. Do not mutate inputs.",
            [
                [[], "A", "A"],
                [[], "A", "B"],
                [[["A", "B", "3/2"]], "A", "B"],
                [[["A", "B", "3/2"]], "B", "A"],
                [[["A", "B", "2/1"], ["A", "B", "5/2"]], "A", "B"],
                [[["A", "B", "2/1"], ["B", "C", "3/1"], ["A", "C", "5/1"]], "A", "C"],
                [[["A", "B", "1/2"], ["B", "A", "4/1"], ["B", "C", "6/4"]], "A", "C"],
                [[["A", "B", "10/1"], ["B", "A", "10/1"], ["A", "C", "1/3"]], "A", "C"],
                [[["A", "B", "3/7"], ["B", "C", "7/3"], ["A", "C", "999/1000"]], "A", "C"],
            ]
            + [
                [
                    [
                        [a, b, f"{rng.randrange(1, 9)}/{rng.randrange(1, 9)}"]
                        for a in "ABCDE"
                        for b in "ABCDE"
                        if a != b and rng.random() < 0.45
                    ],
                    "A",
                    rng.choice("CDE"),
                ]
                for _ in range(4)
            ],
        ),
    ]
    result = []
    for i, (family, tier, fn, prompt, args_list) in enumerate(rows):
        reference = inspect.getsource(fn).replace(f"def {fn.__name__}(", "def solve(", 1)
        tests = [{"args": args, "expected": fn(*args)} for args in args_list]
        result.append(
            {
                "sample_id": f"adv2-code-{i + 1 + OFFSET:02d}",
                "input": {"problem": prompt, "format": "function", "entry_point": "solve"},
                "expected": {
                    "mode": "function",
                    "entry_point": "solve",
                    "tests": tests,
                    "reference": reference,
                    "preserve_args": True,
                    "atol": 0,
                },
                "metadata": {
                    "family": family,
                    "challenge_type": family,
                    "difficulty": tier,
                    "quick": False,
                    "extended": True,
                    "source": "MCB Original",
                    "difficulty_status": "authored-provisional",
                },
            }
        )
    return result


SKILLS: dict[str, list[str]] = {
    "adv2-code-17": ["state-tracking", "temporal-scope", "boundary-precision"],
    "adv2-code-18": ["rule-precedence", "state-tracking"],
    "adv2-code-19": ["ordering-ties", "negation"],
    "adv2-code-20": ["combinatorial-search", "rule-precedence", "ordering-ties"],
    "adv2-code-21": ["state-tracking", "boundary-precision"],
    "adv2-code-22": ["temporal-scope", "boundary-precision"],
    "adv2-code-23": ["ordering-ties", "rule-precedence"],
    "adv2-code-24": ["multi-hop", "abstention"],
    "adv2-code-25": ["temporal-scope", "ordering-ties", "distractor-filtering"],
    "adv2-code-26": ["temporal-scope", "boundary-precision"],
    "adv2-code-27": ["state-tracking"],
    "adv2-code-28": ["combinatorial-search", "ordering-ties"],
    "adv2-code-29": ["state-tracking", "exact-arithmetic"],
    "adv2-code-30": ["temporal-scope", "distractor-filtering", "abstention"],
    "adv2-code-31": ["combinatorial-search", "ordering-ties"],
    "adv2-code-32": ["multi-hop", "combinatorial-search"],
}
