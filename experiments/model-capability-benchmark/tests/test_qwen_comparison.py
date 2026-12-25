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
    kwargs = {"expected_alias": "qwen4-35b-a3b-chat", "expected_profile": "static2",
              "url": "http://127.0.0.1:8081/v1"}
    payload = fixture_manifest()
    assert "pid" not in validate_native_manifest(payload, **kwargs)
    for key, bad in [("model_bytes", 1), ("context", 4096), ("profile", "reference"),
                     ("status", "stopped"), ("worker_config", {}), ("mtp", True)]:
        with pytest.raises(ValueError):
            validate_native_manifest({**payload, key: bad}, **kwargs)


def test_native_memory_warning_policy_is_explicit_and_distinct():
    kwargs = {"expected_alias": "qwen4-35b-a3b-chat", "expected_profile": "static2",
              "url": "http://127.0.0.1:8081/v1"}
    payload = fixture_manifest()
    old_identity = validate_native_manifest(payload, **kwargs)
    assert validate_native_manifest({**payload, "memory_policy": "strict"}, **kwargs) == old_identity
    warned = {**payload, "memory_policy": "warning_override"}
    with pytest.raises(ValueError, match="MCB_NATIVE_ALLOW_MEMORY_WARNINGS"):
        validate_native_manifest(warned, **kwargs)
    identity = validate_native_manifest(warned, **kwargs, allow_memory_warnings=True)
    assert identity == {**old_identity, "memory_policy": "warning_override"}
    for changed in ({"memory_policy": "unknown"}, {"status": "stopped_error"}, {"model_bytes": 1}):
        with pytest.raises(ValueError):
            validate_native_manifest({**warned, **changed}, **kwargs, allow_memory_warnings=True)


def test_registered_modes_and_budget_points():
    registry = load_capability_suite(ROOT).models
    for mode in ("off", "low", "medium", "high", "xhigh"):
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


@pytest.mark.parametrize("mode", ["low", "high", "xhigh"])
def test_qwen4_native_model_card_wire(mode):
    from model_capability_bench.model_card_sampling import resolve_card_sampling

    key = f"qwen4-35b-a3b-native-static2-{mode}"
    registry = load_capability_suite(ROOT).models
    model = registry.resolve(key)
    high = registry.resolve("qwen4-35b-a3b-native-static2-high")
    assert model.model.artifact == high.model.artifact
    assert model.effective_model_id == high.effective_model_id == "qwen4-35b-a3b-reasoner"
    settings, _ = resolve_card_sampling(ROOT, (key,))
    provider = OpenAICompatibleJsonProvider(model, base_url="http://127.0.0.1:8081/v1",
                                            api_key="local", environ={})
    calls = []

    def create(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(
            choices=[SimpleNamespace(finish_reason="stop", message=SimpleNamespace(
                content='{"answer":42}', reasoning_content="calculation"))],
            usage=SimpleNamespace(prompt_tokens=30, completion_tokens=21),
        )

    provider.client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    result = provider.generate(InferenceRequest(
        request_id="qwen4-card-fixture", input="6*7",
        generation=GenerationConfig(temperature=settings["temperature"], max_output_tokens=2048,
                                    seed=42, extra={k: v for k, v in settings.items() if k != "temperature"}),
    ))
    assert result.valid
    assert result.metadata["thinking_mode_requested"] == mode
    assert result.metadata["reasoning_budget_enforced"] is False
    assert len(calls) == 1
    request = calls[0]
    assert request["model"] == "qwen4-35b-a3b-reasoner"
    assert request["temperature"] == 1.0 and request["top_p"] == 0.95
    assert request["max_tokens"] == 2048 and request["seed"] == 42
    assert request["extra_body"] == {"top_k": 20, "min_p": 0.0,
                                    "presence_penalty": 0.0, "think": True,
                                    "reasoning_effort": mode}
    assert "response_format" not in request


def test_native_rss_scope_is_not_korgis():
    from model_capability_bench.telemetry.resources import resource_telemetry_payload

    telemetry = resource_telemetry_payload([], source="native:darwin:ps:pid:rss")
    assert telemetry["summary"]["source"] == "native:darwin:ps:pid:rss"
    assert telemetry["summary"]["process_rss_bytes_peak"] is None


@pytest.mark.parametrize("concurrency,valid", [(1, True), (2, False), (None, False)])
def test_korgis_comparison_checks_scoped_status(tmp_path, monkeypatch, concurrency, valid):
    from model_capability_bench.runtimes.korgis import KorgisManagedRuntime

    model = load_capability_suite(ROOT).models.resolve("qwen3.8-27b-ud-q4km-compare-off")
    key = model.effective_model_id
    artifact = tmp_path / "verified.gguf"
    artifact.touch()
    original_stat = Path.stat

    def stat(path, *args, **kwargs):
        if path == artifact:
            result = original_stat(path, *args, **kwargs)
            return SimpleNamespace(st_size=16464440224, st_mode=result.st_mode)
        return original_stat(path, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", stat)
    calls = []

    class Control:
        def health(self):
            return {"ok": True, "model_key": key, "ctx_size": 8192,
                    "enable_thinking": False, "show_thinking": True}

        def activate(self, requested_key, config):
            assert requested_key == key
            assert config["max_concurrent_requests"] == 1
            return {"ok": True, "key": key, "cfg": {"model_path": str(artifact)}}

        def status(self):
            calls.append("status")
            return {"default_model": key, "max_concurrent_requests": 1,
                    "models": {key: {"max_concurrent_requests": concurrency}}}

    provider = object()
    runtime = KorgisManagedRuntime(
        environ={"KORGIS_BASE_URL": "http://127.0.0.1:1235/v1",
                 "QWEN38_VERIFIED_GGUF": str(artifact), "MCB_RESOURCE_TELEMETRY": "0"},
        provider_builder=lambda *_: provider,
        control_factory=lambda **_: Control(),
    )
    if valid:
        assert runtime.prepare(model) is provider
        assert runtime.execution_metadata(model)["runtime_config"]["max_concurrent_requests"] == 1
    else:
        with pytest.raises(RuntimeError, match="concurrency|max_concurrent_requests"):
            runtime.prepare(model)
    assert calls == ["status"]


@pytest.mark.parametrize("size", ["0.8", "2", "4", "9"])
@pytest.mark.parametrize("mode", ["off", "on"])
def test_qwen35_comparison_registry(size, mode):
    item = load_capability_suite(ROOT).models.resolve(
        f"qwen3.5-{size}b-q4km-compare-{mode}"
    )
    assert item.effective_model_id == f"qwen3.5-{size}b-q4km"
    assert item.model.metadata["comparison_thinking"] == mode
    assert item.model.metadata["supports_response_format"] is False
    assert item.model.metadata["chat_controls"]["enable_thinking"] is (mode == "on")


@pytest.mark.parametrize("bad", [None, "path", "hash", "concurrency", "thinking"])
@pytest.mark.parametrize("mode", ["off", "on"])
def test_qwen35_comparison_artifact_and_mode(tmp_path, bad, mode):
    import hashlib

    from model_capability_bench.runtimes.korgis import KorgisManagedRuntime

    model = load_capability_suite(ROOT).models.resolve(f"qwen3.5-4b-q4km-compare-{mode}")
    key = model.effective_model_id
    path = tmp_path / "verified.gguf"
    path.write_bytes(b"fixture")
    expected = hashlib.sha256(b"fixture").hexdigest()

    class Control:
        def health(self):
            return {"ok": True, "model_key": key, "ctx_size": 8192,
                    "enable_thinking": (mode == "on") != (bad == "thinking"), "show_thinking": True,
                    "max_concurrent_requests": 2 if bad == "concurrency" else 1}

        def activate(self, requested_key, config):
            assert requested_key == key
            assert config["enable_thinking"] is (mode == "on")
            return {"ok": True, "key": key, "cfg": {
                "model_path": str(tmp_path / "other.gguf" if bad == "path" else path)
            }}

    provider = object()
    runtime = KorgisManagedRuntime(
        environ={"KORGIS_BASE_URL": "http://127.0.0.1:1235/v1",
                 "QWEN35_VERIFIED_GGUF": str(path),
                 "QWEN35_EXPECTED_SHA256": "0" * 64 if bad == "hash" else expected,
                 "MCB_RESOURCE_TELEMETRY": "0"},
        provider_builder=lambda *_: provider,
        control_factory=lambda **_: Control(),
    )
    if bad:
        with pytest.raises(RuntimeError):
            runtime.prepare(model)
    else:
        assert runtime.prepare(model) is provider
        assert runtime.execution_metadata(model)["verified_artifact_sha256"] == expected


def test_qwen35_unsloth_overlay_and_launcher_pins_agree():
    import subprocess

    import yaml
    overlay = yaml.safe_load((ROOT / "korgis-qwen35-unsloth.yaml").read_text())["models"]
    helper = (ROOT / "scripts/qwen35_local_artifacts.sh").read_text()
    for size in ("2", "4", "9"):
        entry = overlay[f"qwen3.5-{size}b-q4km"]
        assert entry["lmstudio_path"] == f"unsloth/Qwen3.5-{size}B-GGUF"
        assert entry["path"] == f"~/.local-llm/models/Qwen3.5-{size}B-Q4_K_M.gguf"
        assert entry["sha256"] in helper
        assert entry["thinking_mode"] == "switchable"
    for script in ("run_qwen35_comparison.sh", "run_qwen35_pair_batch.sh", "qwen35_local_artifacts.sh"):
        subprocess.run(["bash", "-n", str(ROOT / "scripts" / script)], check=True)



def test_qwen35_modes_have_different_model_signatures():
    from model_capability_bench.observability.signatures import model_signature
    registry = load_capability_suite(ROOT).models
    for size in ("0.8", "2", "4", "9"):
        off = registry.resolve(f"qwen3.5-{size}b-q4km-compare-off")
        on = registry.resolve(f"qwen3.5-{size}b-q4km-compare-on")
        assert off.effective_model_id == on.effective_model_id
        assert off.model.artifact == on.model.artifact
        assert model_signature(off) != model_signature(on)
