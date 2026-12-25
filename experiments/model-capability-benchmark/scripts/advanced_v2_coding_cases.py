"""Trusted authored reference functions and fixed input vectors for Advanced v2.

Only these repository-authored solutions run during fixture generation. The
model's generated code is never executed by this script or on the host.
"""

from __future__ import annotations

import inspect
import random
from collections import defaultdict
from itertools import product


def intervals(items):
    result = []
    for a, b in sorted(items):
        if result and a <= result[-1][1]:
            result[-1][1] = max(result[-1][1], b)
        else:
            result.append([a, b])
    return result


def route(edges, start, end, exact):
    costs = {start: 0}
    for _ in range(exact):
        nxt = {}
        for a, b, w in edges:
            if a in costs:
                nxt[b] = min(nxt.get(b, float("inf")), costs[a] + w)
        costs = nxt
    return costs.get(end)


def ledger(events):
    balances = {}
    seen = set()
    rejected = []
    for ident, account, delta in events:
        if ident in seen:
            continue
        seen.add(ident)
        balance = balances.get(account, 0)
        if balance + delta < 0:
            rejected.append(ident)
        else:
            balances[account] = balance + delta
    return {"balances": balances, "rejected": rejected}


def pointer(doc, path):
    if path == "":
        return doc
    if not path.startswith("/"):
        return None
    for raw in path[1:].split("/"):
        if any(
            c == "~" and (i + 1 == len(raw) or raw[i + 1] not in "01") for i, c in enumerate(raw)
        ):
            return None
        token = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(doc, dict) and token in doc:
            doc = doc[token]
        elif (
            isinstance(doc, list)
            and token.isascii()
            and token.isdigit()
            and (token == "0" or not token.startswith("0"))
            and int(token) < len(doc)
        ):
            doc = doc[int(token)]
        else:
            return None
    return doc


def allocation(total, weights):
    if not weights:
        return []
    denom = sum(weights)
    values = [total * w // denom for w in weights]
    order = sorted(range(len(weights)), key=lambda i: (-(total * weights[i] % denom), i))
    for i in order[: total - sum(values)]:
        values[i] += 1
    return values


def access(roles, assigned, resource):
    seen = set()
    allowed = False
    stack = list(assigned)
    while stack:
        r = stack.pop()
        if r in seen or r not in roles:
            continue
        seen.add(r)
        role = roles[r]
        if resource in role["deny"] or "*" in role["deny"]:
            return False
        allowed = allowed or resource in role["allow"] or "*" in role["allow"]
        stack.extend(role["inherits"])
    return allowed


def schedule(jobs):
    previous = None
    chosen = []
    for ident, start, end in sorted(jobs, key=lambda j: (j[2], j[1], j[0])):
        if previous is None or start >= previous:
            chosen.append(ident)
            previous = end
    return chosen


def expand(text):
    # Grammar segments: literal lowercase letters or positive integer count
    # immediately followed by [sequence], nesting allowed.
    stack = []
    current = ""
    number = ""
    for ch in text:
        if ch.isdigit():
            number += ch
        elif ch == "[":
            stack.append((current, int(number)))
            current = ""
            number = ""
        elif ch == "]":
            prefix, n = stack.pop()
            current = prefix + current * n
        else:
            current += ch
    return current


def limiter(requests, limit, window):
    accepted = defaultdict(list)
    result = []
    for t, user in requests:
        accepted[user] = [v for v in accepted[user] if v > t - window]
        ok = len(accepted[user]) < limit
        if ok:
            accepted[user].append(t)
        result.append(ok)
    return result


def partition(values, k):
    # Small frozen domains; exhaustive cuts are independent of expected DP.
    from itertools import combinations

    if not values or k < 1 or k > len(values):
        return None
    return min(
        max(sum(values[a:b]) for a, b in zip((0, *cuts), (*cuts, len(values))))
        for cuts in combinations(range(1, len(values)), k - 1)
    )


def flatten(record):
    result = {}

    def walk(v, path):
        if isinstance(v, dict) and v:
            for k, child in v.items():
                walk(child, path + [k.replace("~", "~0").replace("/", "~1")])
        elif isinstance(v, list) and v:
            for i, child in enumerate(v):
                walk(child, path + [str(i)])
        else:
            result["/" + "/".join(path) if path else ""] = v

    walk(record, [])
    return result


def dependencies(graph):
    nodes = sorted(set(graph) | {v for deps in graph.values() for v in deps})
    done = []
    while len(done) < len(nodes):
        ready = [n for n in nodes if n not in done and set(graph.get(n, [])) <= set(done)]
        if not ready:
            return []
        done.append(ready[0])
    return done


def reservations(capacity, events):
    active = {}
    rejected = []
    for action, ident, amount in events:
        if action == "cancel":
            active.pop(ident, None)
        elif amount > 0 and ident not in active and sum(active.values()) + amount <= capacity:
            active[ident] = amount
        else:
            rejected.append(ident)
    return {"used": sum(active.values()), "active": sorted(active), "rejected": rejected}


def reconciliation(expected, observed):
    # Two lists of independently repeated [SKU, numeric quantity] records.
    a = defaultdict(int)
    b = defaultdict(int)
    for k, v in expected:
        a[k] += v
    for k, v in observed:
        b[k] += v
    return [[k, b[k] - a[k]] for k in sorted(set(a) | set(b)) if b[k] != a[k]]


def components(nodes, edges):
    adj = {n: set() for n in nodes}
    for a, b in edges:
        adj[a].add(b)
        adj[b].add(a)
    out = []
    unseen = set(nodes)
    while unseen:
        start = min(unseen)
        found = set()
        todo = [start]
        while todo:
            v = todo.pop()
            if v not in found:
                found.add(v)
                todo.extend(adj[v] - found)
        unseen -= found
        out.append(sorted(found))
    return out


def windows(values, size, limit):
    if size <= 0 or size > len(values):
        return []
    return [i for i in range(len(values) - size + 1) if sum(values[i : i + size]) >= limit]


def coding_cases():
    # Cross-domain tasks, not variants of one prompt. All outputs have a
    # deterministic JSON-compatible oracle; fixed random edge vectors are
    # generated once at authoring time (never at inference time).
    rng = random.Random(92026)
    role = lambda inherits=(), allow=(), deny=(): {
        "inherits": list(inherits),
        "allow": list(allow),
        "deny": list(deny),
    }
    rows = [
        (
            "interval-repair",
            "hard",
            intervals,
            "solve(items) merges intersecting closed integer intervals, including shared endpoints, but not integer-adjacent disjoint intervals. Return sorted merged [start,end] lists. Endpoints are normalized. Do not mutate input. Repair the flawed function: def solve(items): return sorted(items)",
            [
                [[]],
                [[[1, 3], [3, 5]]],
                [[[1, 2], [3, 4]]],
                [[[9, 11], [1, 8], [3, 4], [8, 9]]],
                [[[0, 0], [0, 0]]],
                [[[-6, -2], [-3, 0]]],
                [[[2, 7], [3, 4]]],
                [[[8, 9], [1, 3], [5, 7]]],
            ]
            + [
                [[sorted([rng.randint(-12, 12), rng.randint(-12, 12)]) for _ in range(7)]]
                for _ in range(6)
            ],
        ),
        (
            "exact-hop-route",
            "challenge",
            route,
            "solve(edges,start,end,exact) returns the minimum cost of a directed WALK using exactly exact edges, or None if none exists. Nonnegative integer weights; parallel edges and repeated vertices allowed. exact=0 permits only start=end. Do not mutate inputs.",
            [
                [[], "A", "A", 0],
                [[], "A", "B", 0],
                [[["A", "B", 2]], "A", "B", 1],
                [[["A", "B", 1]], "A", "B", 2],
                [[["A", "B", 9], ["A", "B", 3]], "A", "B", 1],
                [[["A", "B", 1], ["B", "A", 2]], "A", "A", 2],
                [[["A", "A", 2], ["A", "B", 1]], "A", "B", 3],
                [[["A", "B", 3], ["B", "C", 4], ["A", "C", 1]], "A", "C", 2],
            ]
            + [
                [
                    [
                        [a, b, rng.randrange(10)]
                        for a, b in product("ABC", repeat=2)
                        if rng.random() < 0.65
                    ],
                    "A",
                    "C",
                    k,
                ]
                for k in range(1, 7)
            ],
        ),
        (
            "ledger-event-state",
            "challenge",
            ledger,
            "solve(events) processes ordered [event_id,account,delta] integer-cent events from zero balances. First occurrence of ID consumes it even when debit rejected. Reject a debit leaving balance negative. A successfully applied event creates an account even if balance zero. Return {'balances':dict,'rejected':list of IDs in order}. Do not mutate inputs.",
            [
                [[]],
                [[["a", "X", -5], ["a", "X", 10]]],
                [[["a", "X", 4], ["b", "X", -4]]],
                [[["a", "X", 4], ["b", "Y", -1], ["c", "Y", 0]]],
                [[["a", "X", 8], ["a", "Y", 2], ["b", "X", -10], ["b", "X", 3]]],
                [[["a", "Z", 0]]],
                [[["a", "X", 5], ["b", "X", -5], ["c", "X", -1], ["d", "X", 3]]],
                [[["x", "A", 6], ["y", "B", 9], ["z", "A", -2]]],
            ]
            + [
                [
                    [
                        [str(rng.randrange(6)), rng.choice("XY"), rng.randrange(-5, 8)]
                        for _ in range(12)
                    ]
                ]
                for _ in range(5)
            ],
        ),
        (
            "json-pointer-patch",
            "hard",
            pointer,
            "solve(doc,path) resolves JSON Pointer. Empty path returns doc. Otherwise must start '/'; tokens unescape ~1 then ~0, an unpaired/unknown ~ escape is invalid. Dictionary keys literal; array indices ASCII decimal, no leading zero except 0; invalid returns None. Never mutate input.",
            [
                [{"a": [1, 2]}, "/a/1"],
                [{"a": [1, 2]}, "/a/01"],
                [{"a": [1, 2]}, "/a/-1"],
                [{"a/b": {"~x": 3}}, "/a~1b/~0x"],
                [{"": 4}, "/"],
                [{"a": 1}, ""],
                [{"~1": 8}, "/~01"],
                [{"~2": 9}, "/~2"],
                [["x"], "/0"],
                [["x"], "/1"],
                [{"a": None}, "/a"],
                [{"a": 1}, "/a/x"],
                [{"z": 2}, "z"],
                [["x"], "/٠"],
            ],
        ),
        (
            "largest-remainder",
            "hard",
            allocation,
            "solve(total,weights) allocates nonnegative integer cents across positive integer weights. Floor each exact proportional share, distribute leftover by largest fractional remainder, tie original index. Empty weights -> []. Return integer amounts in input order. Do not use float approximations or mutate inputs.",
            [
                [0, [1, 3]],
                [1, [1, 1, 1]],
                [101, [2, 3, 5]],
                [10, [9, 8, 7]],
                [7, [100, 1, 1]],
                [3, []],
                [10**16 + 1, [10**16 + 3, 10**16 + 1, 3]],
                [2, [1, 1, 1, 1]],
            ]
            + [[rng.randrange(10000), [rng.randrange(1, 100) for _ in range(6)]] for _ in range(6)],
        ),
        (
            "transitive-permissions",
            "challenge",
            access,
            "solve(roles,assigned,resource) returns bool. A role has inherits, allow, deny lists. Resolve all transitive inherited roles, ignore unknown roles, handle cycles. Any deny of resource or '*' overrides all allows; otherwise any matching allow (including '*') grants access. Default deny. Do not mutate inputs.",
            [
                [{}, ["x"], "r"],
                [{"a": role(allow=["r"])}, ["a"], "r"],
                [{"a": role(allow=["*"]), "b": role(deny=["r"])}, ["a", "b"], "r"],
                [{"a": role(["b"]), "b": role(["a"], allow=["r"])}, ["a"], "r"],
                [{"a": role(["b"], allow=["*"]), "b": role(deny=["*"])}, ["a"], "r"],
                [{"a": role(["missing"])}, ["a"], "r"],
                [
                    {"a": role(["b", "c"]), "b": role(allow=["r"]), "c": role(deny=["r"])},
                    ["a"],
                    "r",
                ],
                [{"a": role(allow=["x"], deny=["y"])}, ["a"], "r"],
                [{"a": role(allow=["*"])}, [], "r"],
                [{"a": role(["b"]), "b": role(["c"]), "c": role(allow=["*"])}, ["a"], "z"],
                [{"a": role(["a"], deny=["r"], allow=["*"])}, ["a"], "r"],
                [{"a": role(allow=["*"], deny=["x"])}, ["a"], "r"],
            ],
        ),
        (
            "interval-scheduling",
            "medium",
            schedule,
            "solve(jobs) chooses a maximum-count nonoverlapping schedule of [id,start,end] with start<end. End time is exclusive. Use greedy earliest finish; ties earlier start then lexicographic ID. Return selected IDs in execution order; no mutation.",
            [
                [[]],
                [[["x", 0, 1]]],
                [[["x", 0, 4], ["y", 1, 2], ["z", 2, 3]]],
                [[["b", 0, 1], ["a", 0, 1], ["c", 1, 2]]],
                [[["t", 1, 4], ["s", 0, 4]]],
                [[["x", -3, 0], ["y", 0, 1]]],
                [[["b", 2, 3], ["a", 1, 2]]],
                [[["a", 0, 10], ["b", 1, 2], ["c", 2, 3], ["d", 3, 4]]],
            ]
            + [
                [
                    [
                        [str(i), s, s + rng.randrange(1, 7)]
                        for i, s in enumerate(rng.choices(range(-5, 15), k=10))
                    ]
                ]
                for _ in range(5)
            ],
        ),
        (
            "nested-expansion",
            "hard",
            expand,
            "solve(text) expands a valid string made from lowercase letters and nested positive decimal counts n[sequence]. Counts can have multiple digits; empty sequences permitted; output length <= 2000. Return expanded string. No regex-only assumption about nesting.",
            [
                [""],
                ["abc"],
                ["3[a]"],
                ["2[a3[b]]"],
                ["2[ab]z3[c]"],
                ["10[x]"],
                ["3[]a"],
                ["2[2[a]b]"],
                ["1[1[x]]"],
                ["a2[b2[c]d]e"],
                ["2[a]2[a]"],
                ["12[ab]"],
                ["2[3[]x]"],
                ["a2[b]c"],
            ],
        ),
        (
            "rolling-rate-window",
            "challenge",
            limiter,
            "solve(requests,limit,window) returns one bool per [timestamp,user] (nondecreasing integer timestamps, ties allowed). Count accepted requests for that user in (t-window,t], accept if count<limit; rejected requests do not extend window. limit>=0, window>0. Do not mutate inputs.",
            [
                [[], 2, 5],
                [[[0, "a"], [0, "a"], [0, "a"], [5, "a"]], 2, 5],
                [[[0, "a"], [1, "a"], [2, "a"], [3, "a"]], 1, 3],
                [[[1, "a"], [1, "b"], [1, "a"]], 1, 2],
                [[[0, "a"]], 0, 1],
                [[[0, "a"], [4, "a"], [5, "a"]], 1, 5],
                [[[-3, "a"], [-1, "a"], [0, "a"]], 1, 3],
                [[[0, "a"], [0, "b"], [1, "b"], [6, "b"]], 1, 5],
            ]
            + [
                [
                    [[t // 2, rng.choice("ab")] for t in range(12)],
                    rng.randrange(1, 4),
                    rng.randrange(1, 5),
                ]
                for _ in range(5)
            ],
        ),
        (
            "minimax-partition",
            "challenge",
            partition,
            "solve(values,k) partitions positive integer list into exactly k nonempty contiguous segments, minimizing the largest segment sum. Return that minimum integer. Return None if list empty or k outside [1,len(values)]. Do not mutate inputs.",
            [
                [[], 1],
                [[5], 1],
                [[1], 2],
                [[7, 2, 5, 10, 8], 2],
                [[1, 2, 3, 4, 5], 3],
                [[1, 1, 1, 1], 3],
                [[3, 9, 1], 1],
                [[3, 9, 1], 3],
                [[8, 1, 1, 8], 2],
            ]
            + [[[rng.randrange(1, 20) for _ in range(9)], rng.randrange(1, 10)] for _ in range(5)],
        ),
        (
            "flatten-json",
            "hard",
            flatten,
            "solve(record) returns a dict mapping JSON Pointer paths to scalar leaves and empty containers. Traverse lists by index, escape '~' as '~0' then '/' as '~1' in dictionary keys. Root scalar or empty container uses path ''. Preserve exact values; no mutation.",
            [
                [{}],
                [[1, 2]],
                ["hi"],
                [None],
                [{"a/b": {"~": False}}],
                [{"a": [{}, [], {"x": 3}]}],
                [{"": 0}],
                [{"a": {"0": "z"}}],
                [[]],
                [{"a/b": 4, "a": {"b": 5}}],
                [{"x": [1, {"y": None}]}],
                [{"~1": [{"": ""}]}],
            ],
        ),
        (
            "dependency-cycle",
            "hard",
            dependencies,
            "solve(graph) maps a task to prerequisites. Return a lexicographically smallest valid topological order including prerequisite-only nodes, or [] if any cycle exists (including self-cycle). Duplicate prerequisites are harmless. Repair the flawed implementation: def solve(graph): return sorted(graph). No mutation.",
            [
                [{}],
                [{"b": ["a"]}],
                [{"b": ["a"], "a": ["b"]}],
                [{"a": ["a"]}],
                [{"c": ["b", "a"], "d": ["a"]}],
                [{"z": [], "a": ["y"]}],
                [{"a": ["b", "b"], "b": []}],
                [{"c": ["a"], "b": ["a"], "a": []}],
                [{"a": ["c"], "b": ["a"], "c": ["b"], "d": []}],
                [{"b": [], "a": []}],
                [{"z": ["x", "y"], "y": ["x"]}],
                [{"m": ["n"], "a": ["n"]}],
            ],
        ),
        (
            "reservation-machine",
            "challenge",
            reservations,
            "solve(capacity,events) processes [action,id,amount] in order; action 'reserve' or 'cancel'. Reserve positive amount only if ID not active and capacity permits. Cancel ignores amount; unknown cancels no-op. Return {'used':int,'active':sorted IDs,'rejected':list of rejected reserve IDs in order}. No mutation.",
            [
                [0, []],
                [4, [["reserve", "a", 4], ["reserve", "b", 1]]],
                [5, [["reserve", "a", 3], ["cancel", "a", 99], ["reserve", "a", 5]]],
                [2, [["reserve", "a", 0], ["reserve", "a", -1]]],
                [4, [["cancel", "z", 0], ["reserve", "a", 3]]],
                [
                    9,
                    [
                        ["reserve", "a", 1],
                        ["reserve", "a", 1],
                        ["cancel", "a", 0],
                        ["reserve", "a", 2],
                    ],
                ],
                [
                    4,
                    [
                        ["reserve", "a", 3],
                        ["reserve", "b", 2],
                        ["cancel", "a", 0],
                        ["reserve", "b", 2],
                    ],
                ],
                [10, [["reserve", "z", 3], ["reserve", "a", 2]]],
            ]
            + [
                [
                    rng.randrange(1, 8),
                    [
                        [rng.choice(["reserve", "cancel"]), rng.choice("abc"), rng.randrange(-1, 6)]
                        for _ in range(10)
                    ],
                ]
                for _ in range(5)
            ],
        ),
        (
            "repeat-key-reconcile",
            "medium",
            reconciliation,
            "solve(expected,observed) receives lists [SKU,signed integer quantity]. Sum duplicates independently, subtract expected from observed with absent SKU treated as zero. Return sorted [sku,delta] entries excluding zeros. No mutation.",
            [
                [[], []],
                [[["a", 1]], [["a", 1]]],
                [[["a", 2], ["a", 3]], [["a", 3]]],
                [[["z", 4]], [["a", 5]]],
                [[["a", -2]], [["a", 3]]],
                [[["b", 2], ["a", 1]], [["b", 3], ["a", 2]]],
                [[["a", 3]], [["a", 2], ["a", 1]]],
                [[["z", 0]], [["z", 0]]],
            ]
            + [
                [
                    [[rng.choice("abcd"), rng.randrange(-3, 6)] for _ in range(6)],
                    [[rng.choice("abcd"), rng.randrange(-3, 6)] for _ in range(7)],
                ]
                for _ in range(5)
            ],
        ),
        (
            "graph-components",
            "hard",
            components,
            "solve(nodes,edges) returns the connected components of an undirected graph. All edge endpoints are in nodes; isolated nodes, duplicate edges, and self loops allowed. Each component sorted lexicographically and components sorted by first element. No mutation.",
            [
                [[], []],
                [["a"], []],
                [["c", "a", "b"], []],
                [["a", "b", "c"], [["b", "a"], ["b", "c"]]],
                [["a", "b", "c", "d"], [["a", "b"], ["c", "d"]]],
                [["a", "b"], [["a", "a"], ["a", "b"], ["b", "a"]]],
                [["a", "b", "c"], [["a", "c"]]],
                [["z", "x", "y"], [["z", "y"]]],
            ]
            + [
                [
                    list("abcde"),
                    [[a, b] for a, b in product("abcde", repeat=2) if rng.random() < 0.17],
                ]
                for _ in range(5)
            ],
        ),
        (
            "sliding-window-repair",
            "medium",
            windows,
            "solve(values,size,limit) returns all starting indices whose contiguous window of exactly size integers sums to at least limit. Include final valid window, allow negatives, invalid size returns []. Repair: def solve(values,size,limit): return [i for i in range(len(values)-size) if sum(values[i:i+size])>limit]. No mutation.",
            [
                [[], 1, 0],
                [[1, 2, 3], 2, 3],
                [[1, 2, 3], 3, 6],
                [[1], 1, 1],
                [[1], 0, 1],
                [[1], 2, 1],
                [[2, -3, 4], 2, 1],
                [[0, 0], 1, 0],
            ]
            + [
                [
                    [rng.randrange(-6, 7) for _ in range(12)],
                    rng.randrange(1, 13),
                    rng.randrange(-5, 8),
                ]
                for _ in range(6)
            ],
        ),
    ]
    result = []
    for i, (family, tier, fn, prompt, args_list) in enumerate(rows):
        reference = inspect.getsource(fn).replace(f"def {fn.__name__}(", "def solve(", 1)
        if fn in (limiter, reconciliation):
            reference = "from collections import defaultdict\n" + reference
        tests = [{"args": args, "expected": fn(*args)} for args in args_list]
        result.append(
            {
                "sample_id": f"adv2-code-{i + 1:02d}",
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
                    "quick": i < 8,
                    "source": "MCB Original",
                    "difficulty_status": "authored-provisional",
                },
            }
        )
    return result
