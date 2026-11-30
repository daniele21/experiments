from __future__ import annotations

from pathlib import Path

from imagegen_bench.planning import build_run_plan
from imagegen_bench.prompts import load_prompt_cases

ROOT = Path(__file__).parents[1]


def test_visual_notext_suite_has_16_text_free_prompts() -> None:
    cases = load_prompt_cases(ROOT / "prompt_suites" / "visual_notext_v1.yaml")
    assert len(cases) == 16
    assert {case.category for case in cases} == {
        "macro_textures",
        "photorealism_lighting",
        "architecture_landscape",
        "compositional_notext",
    }
    for case in cases:
        assert "exact_text" not in case.expectations


def test_notext_pilot_and_full_profiles_resolve_512_base_and_x2_x4() -> None:
    pilot = build_run_plan(
        ROOT,
        model_keys=[
            "flux-3-image-klein-gguf-q5km",
            "flux-3-image-klein-kandinsky-sr-x2",
            "qwen-image-2.1-turbo-gguf-q4km",
            "qwen-image-2.1-turbo-kandinsky-sr-x2",
        ],
        profile_id="notext_pilot",
    )
    assert len(pilot.prompts) == 4
    assert {p.category for p in pilot.prompts} == {
        "macro_textures",
        "photorealism_lighting",
        "architecture_landscape",
        "compositional_notext",
    }
    assert pilot.models[0].generation["size"] == "512x512"
    assert pilot.models[1].generation["upscale_factor"] == 2
    assert pilot.models[2].generation["size"] == "512x512"
    assert pilot.models[3].generation["upscale_factor"] == 2

    full = build_run_plan(
        ROOT,
        model_keys=["qwen-image-2.1-turbo-gguf-q4km"],
        profile_id="notext_full",
    )
    assert len(full.prompts) == 16
