import pytest

from model_capability_bench.reasoning import requested_reasoning, validate_runtime_reasoning


def test_explicit_control_conflict_and_legacy_compatibility():
    metadata = {"reasoning_policy": "explicit", "chat_controls": {"reasoning_effort": "low"}}
    assert requested_reasoning(metadata, {}) == {"reasoning_effort": "low"}
    with pytest.raises(ValueError, match="conflicts"):
        requested_reasoning(metadata, {"reasoning_effort": "high"})
    assert requested_reasoning({"chat_controls": {"reasoning_effort": "low"}}, {}) == {}


def test_health_must_advertise_requested_controls():
    health = {"reasoning_controls": {"effort_levels": ["low", "high"], "budget_supported": False}}
    validate_runtime_reasoning({"reasoning_effort": "low"}, health)
    with pytest.raises(ValueError, match="budget"):
        validate_runtime_reasoning({"reasoning_budget": 128}, health)
    with pytest.raises(ValueError, match="effort"):
        validate_runtime_reasoning({"reasoning_effort": "low"}, {})


def test_numeric_strength_is_opt_in_and_cannot_mix_with_native_effort():
    health = {"reasoning_controls": {"system_strength_values": [32, 64, 256, 512]}}
    validate_runtime_reasoning({"reasoning_strength": 64}, health)
    with pytest.raises(ValueError, match="strength"):
        validate_runtime_reasoning({"reasoning_strength": 128}, health)
    with pytest.raises(ValueError, match="not both"):
        requested_reasoning({}, {"reasoning_strength": 64, "reasoning_effort": "medium"})
