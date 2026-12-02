"""Pure Pareto and budget selection helpers; absent evidence is never zero."""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from numbers import Real
from typing import Any

Point = Mapping[str, Any]
Objectives = Mapping[str, str]


def _value(point: Point, key: str) -> float | None:
    value = point.get(key)
    if isinstance(value, bool) or not isinstance(value, Real) or not math.isfinite(value):
        return None
    return float(value)


def _validate(objectives: Objectives) -> None:
    if not objectives or any(direction not in ("min", "max") for direction in objectives.values()):
        raise ValueError("objectives must be a non-empty metric -> min/max mapping")


def eligible(point: Point, objectives: Objectives) -> bool:
    _validate(objectives)
    return all(_value(point, key) is not None for key in objectives)


def dominates(a: Point, b: Point, objectives: Objectives) -> bool:
    _validate(objectives)
    if not eligible(a, objectives) or not eligible(b, objectives):
        return False
    strict = False
    for key, direction in objectives.items():
        av, bv = _value(a, key), _value(b, key)
        assert av is not None and bv is not None
        if (direction == "min" and av > bv) or (direction == "max" and av < bv):
            return False
        strict |= av != bv
    return strict


def pareto_frontier(points: Sequence[Point], objectives: Objectives) -> list[Point]:
    _validate(objectives)
    candidates = [p for p in points if eligible(p, objectives)]
    return [p for p in candidates if not any(dominates(q, p, objectives) for q in candidates)]


def select_under_budget(
    points: Sequence[Point],
    constraints: Mapping[str, float],
    objective: tuple[str, str],
) -> list[Point]:
    key, direction = objective
    _validate({key: direction})
    for metric, limit in constraints.items():
        if _value({metric: limit}, metric) is None:
            raise ValueError(f"invalid constraint: {metric}")
    candidates = []
    for point in points:
        if not eligible(point, {key: direction}):
            continue
        if all(
            (value := _value(point, metric)) is not None and value <= limit
            for metric, limit in constraints.items()
        ):
            candidates.append(point)
    if not candidates:
        return []
    scores = [_value(point, key) for point in candidates]
    best = (min if direction == "min" else max)(scores)
    return [point for point in candidates if _value(point, key) == best]
