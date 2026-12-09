from pathlib import Path

import pytest

from imagegen_bench.pipelines import build_efficiency_plan, describe_plan

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    "profile,counts,finals",
    [
        ("efficiency_smoke", (18, 18, 12), 36),
        ("efficiency_pilot", (144, 144, 96), 288),
        ("efficiency_robust", (432, 432, 288), 864),
    ],
)
def test_efficiency_plan(profile, counts, finals):
    plan = build_efficiency_plan(ROOT, profile)
    data = describe_plan(plan)
    assert tuple(data["counts"].values()) == counts
    assert data["final_outputs"] == finals
    assert len(plan.models) == 16
    assert len({m.model_key for m in plan.models}) == 16
    assert sum(m.benchmark_mapping["final_candidate"] for m in plan.models) == 12
    by_key = {m.model_key: m for m in plan.models}
    for model in plan.models:
        if model.base_model_key:
            assert model.base_model == by_key[model.base_model_key]
            assert model.base_model.generation["size"] == (
                f'{model.benchmark_mapping["native_size"]}x'
                f'{model.benchmark_mapping["native_size"]}'
            )
            if model.provider_type == "kandinsky-imagesr":
                assert model.generation["creativity"] == 4
    assert describe_plan(build_efficiency_plan(ROOT, profile)) == data
