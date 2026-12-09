from pathlib import Path

from imagegen_bench.pipelines import build_highres_plan, build_local_plan, describe_plan

ROOT = Path(__file__).resolve().parents[1]


def test_highres_is_separate_and_has_no_interpolation_arms():
    plan = build_highres_plan(ROOT)
    data = describe_plan(plan)
    assert plan.profile_id == "highres_pilot"
    assert len(plan.prompts) == 12
    assert len({p.category for p in plan.prompts}) == 6
    assert all(sum(p.category == c for p in plan.prompts) == 2
               for c in {p.category for p in plan.prompts})
    assert plan.outputs_per_prompt == 1
    assert data["counts"] == {"native": 24, "kandinsky": 24, "lanczos": 0}
    assert data["final_outputs"] == 24
    assert len(plan.models) == 4
    by_key = {m.model_key: m for m in plan.models}
    for model in plan.models:
        mapping = model.benchmark_mapping
        assert model.model_key.startswith("hr-")
        assert mapping["highres"] and not mapping.get("efficiency")
        assert mapping["native_size"] == 1024
        if model.base_model_key:
            assert model.base_model == by_key[model.base_model_key]
            assert model.base_model.generation["size"] == "1024x1024"
            assert model.generation["upscale_factor"] == 4
            assert model.generation["creativity"] == mapping["creativity"] == 4
            assert mapping["target_size"] == 4096
            assert mapping["final_candidate"]
        else:
            assert model.generation["size"] == "1024x1024"
            assert mapping["target_size"] == 1024
            assert not mapping["final_candidate"]
    assert describe_plan(build_local_plan(ROOT, "highres_pilot")) == data
