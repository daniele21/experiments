from imagegen_bench.pareto import dominates, pareto_frontier, select_under_budget

OBJECTIVES = {"quality": "max", "latency": "min"}


def test_tradeoffs_ties_and_dominance():
    a = {"quality": 0.8, "latency": 10}
    b = {"quality": 0.9, "latency": 20}
    c = {"quality": 0.7, "latency": 11}
    assert dominates(a, c, OBJECTIVES)
    assert not dominates(a, b, OBJECTIVES)
    assert not dominates(a, dict(a), OBJECTIVES)
    assert pareto_frontier([a, b, c, dict(a)], OBJECTIVES) == [a, b, a]


def test_missing_values_do_not_win():
    a = {"quality": 0.8, "latency": 10}
    missing = {"quality": 1.0, "latency": None}
    invalid = {"quality": float("nan"), "latency": 1}
    assert pareto_frontier([missing, a, invalid], OBJECTIVES) == [a]
    assert select_under_budget([missing, a], {"latency": 10}, ("quality", "max")) == [a]
    assert select_under_budget([a], {"memory": 8}, ("quality", "max")) == []


def test_budget_preserves_ties_and_empty_sets():
    a = {"quality": 0.8, "latency": 10}
    b = {"quality": 0.8, "latency": 9}
    assert select_under_budget([a, b], {"latency": 10}, ("quality", "max")) == [a, b]
    assert pareto_frontier([], OBJECTIVES) == []
