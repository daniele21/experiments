from pathlib import Path

from imagegen_bench.pipelines import build_local_plan, describe_plan


ROOT = Path(__file__).resolve().parents[1]


def test_showcase_has_twenty_matched_triplets():
    plan = build_local_plan(ROOT, "highres_showcase")
    description = describe_plan(plan)
    assert len(plan.prompts) == 10
    assert len({p.prompt_id for p in plan.prompts}) == 10
    assert description["counts"] == {"native": 20, "kandinsky": 20, "lanczos": 20}
    assert len(plan.models) == 6
    for generator in ("flux", "qwen"):
        key = f"hr-{generator}-native-1024"
        models = {m.model_key: m for m in plan.models}
        source = models[key]
        for suffix, provider in (("-sr4", "kandinsky-imagesr"), ("-lanczos4", "pillow-lanczos")):
            arm = models[key + suffix]
            assert arm.base_model_key == source.model_key
            assert arm.base_model == source
            assert arm.provider_type == provider
            assert arm.benchmark_mapping["target_size"] == 4096
            assert arm.generation["upscale_factor"] == 4


def test_pilot_remains_independent():
    plan = build_local_plan(ROOT, "highres_pilot")
    assert len(plan.prompts) == 12
    assert len(plan.models) == 4
    assert describe_plan(plan)["counts"] == {"native": 24, "kandinsky": 24, "lanczos": 0}
