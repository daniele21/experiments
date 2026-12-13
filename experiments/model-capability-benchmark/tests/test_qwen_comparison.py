from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from benchmark_core import GenerationConfig, InferenceRequest
from model_capability_bench import load_capability_suite
from model_capability_bench.providers.openai_json import OpenAICompatibleJsonProvider
from model_capability_bench.runner.sweeps import expand_sweep, load_sweep
from model_capability_bench.runtimes.native_identity import validate_native_manifest

ROOT = Path(__file__).resolve().parents[1]


def fixture_manifest():
    return {
        "status": "running", "profile": "static2", "port": 8081, "pid": 42,
        "source_revision": "bcead18b6733f7a18f88660a659490a7e6e1738c",
        "model_sha256": "9f4ec1d7a5d00d838ff14ba914076367dd5fa9e58bcb502d0b958de1673ba956",
        "model_bytes": 66253568128, "context": 8192, "mtp": False,
        "session_count": 1, "prefill_chunk": 128, "cache_target_gib": 2,
        "effective_cache": {"cache_experts": 701},
        "host_model": "Mac18,5", "host_ram_bytes": 32 * 1024**3,
        "worker_config": {"DS4_METAL_STREAMING_EXPERT_PREAD_THREADS": "4",
                          "DS4_KN_PREAD_QOS": "utility"},
        "binary_sha256": "a" * 64, "aliases": ["qwen4-35b-a3b-chat"],
    }


def test_native_manifest_fails_closed():
    kwargs = dict(expected_alias="qwen4-35b-a3b-chat", expected_profile="static2",
                  url="http://127.0.0.1:8081/v1")
    payload = fixture_manifest()
    assert "pid" not in validate_native_manifest(payload, **kwargs)
    for key, bad in [("model_bytes", 1), ("context", 4096), ("profile", "reference"),
                     ("status", "stopped"), ("worker_config", {}), ("mtp", True)]:
        with pytest.raises(ValueError):
            validate_native_manifest({**payload, key: bad}, **kwargs)


def test_registered_modes_and_budget_points():
    registry = load_capability_suite(ROOT).models
    for mode in ("off", "low", "medium", "high"):
        item = registry.resolve(f"qwen4-35b-a3b-native-static2-{mode}").model
        assert item.metadata["comparison_thinking"] == mode
        assert item.metadata["supports_response_format"] is False
    for mode in ("off", "on"):
        item = registry.resolve(f"qwen3.8-27b-ud-q4km-compare-{mode}").model
        assert item.metadata["chat_controls"]["enable_thinking"] == (mode == "on")
    points = expand_sweep(load_sweep(ROOT, "thinking-total-budget"))
    assert {p.inference_config["max_output_tokens"] for p in points} == {256, 1024, 2048, 4096}


@pytest.mark.parametrize("mode,finish,reasoning,expected", [
    ("low", "stop", "work", True),
    ("low", "length", "work", False),
    ("off", "stop", "leak", False),
    ("off", "stop", None, True),
])
def test_comparison_provider_keeps_evidence(mode, finish, reasoning, expected):
    model = load_capability_suite(ROOT).models.resolve(f"qwen4-35b-a3b-native-static2-{mode}")
    provider = OpenAICompatibleJsonProvider(
        model, base_url="http://127.0.0.1:8081/v1", api_key="local", environ={}
    )
    calls = []
    response = SimpleNamespace(
        choices=[SimpleNamespace(finish_reason=finish, message=SimpleNamespace(
            content='{"answer":"42"}', reasoning_content=reasoning))],
        usage=SimpleNamespace(prompt_tokens=10, completion_tokens=20),
    )
    def create(**kwargs):
        calls.append(kwargs)
        return response
    provider.client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    result = provider.generate(InferenceRequest(
        request_id="fixture", input="6*7",
        generation=GenerationConfig(temperature=0, max_output_tokens=256, seed=42),
    ))
    assert result.valid is expected
    assert result.raw_output is response
    assert result.metadata["reasoning_tokens_reported"] is None
    assert calls[0]["extra_body"]["think"] == (mode != "off")
    assert "response_format" not in calls[0]


def test_native_rss_scope_is_not_korgis():
    from model_capability_bench.telemetry.resources import resource_telemetry_payload

    telemetry = resource_telemetry_payload([], source="native:darwin:ps:pid:rss")
    assert telemetry["summary"]["source"] == "native:darwin:ps:pid:rss"
    assert telemetry["summary"]["process_rss_bytes_peak"] is None
