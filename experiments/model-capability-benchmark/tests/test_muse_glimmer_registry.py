from pathlib import Path

import pytest
import yaml
from benchmark_core import load_registry, preflight_models

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("KEY, SHA256, size, source", [
    ("muse-glimmer-1.5-30b-q4k", "ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91", 15_686_273_440, "meta-models/Muse-Glimmer-1.5-30B-GGUF"),
    ("muse-glimmer-1.5-30b-q4k-lmstudio", "84af091514b304c0ca3aee7ab4dbb69e1ea83cc52e805ccb82e4a1b3c66b127c", 15_686_273_760, "lmstudio-community/Muse-Glimmer-1.5-30B-GGUF"),
])
def test_muse_glimmer_registry_matches_published_text_artifact(KEY, SHA256, size, source):
    registry = load_registry(ROOT / "models.yaml")
    item = registry.resolve(KEY)
    entry = yaml.safe_load(
        (ROOT / "korgis-muse-glimmer.yaml").read_text()
    )["models"][KEY]
    assert item.runtime.lifecycle == "managed"
    assert item.effective_model_id == KEY
    assert item.model.model_id == "meta-models/Muse-Glimmer-1.5-30B"
    expected_alias = source if KEY.endswith("-lmstudio") else item.model.model_id
    assert entry["model_id"] == expected_alias
    artifact = item.model.artifact
    assert artifact.quantization == entry["quantization"] == "Q4_K"
    assert artifact.size_bytes == size
    assert artifact.metadata["source_repo"] == entry["lmstudio_path"] == source
    assert artifact.metadata["sha256"] == entry["sha256"] == SHA256
    assert artifact.metadata["filename"] == entry["filename"]
    assert entry["thinking_mode"] == "always"
    assert entry["params"]["ctx_size"] == 8192
    assert entry["params"]["max_concurrent_requests"] == 1
    assert entry["params"]["llama_server_min_build"] == 13501
    assert item.model.metadata["speculative_decoding"] is False
    assert preflight_models(registry, registry.select(model_keys=[KEY]),
                            {"KORGIS_BASE_URL": "http://127.0.0.1:1235/v1"}).ok


def test_korgis_muse_glimmer_aliases_are_unique():
    # Mirror the pinned Korgis registry invariant: both map keys and model_id
    # values are aliases and must have exactly one owner.
    entries = yaml.safe_load((ROOT / "korgis-muse-glimmer.yaml").read_text())["models"]
    aliases = {}
    for key, entry in entries.items():
        for alias in {key, entry.get("model_id", key)}:
            assert alias not in aliases or aliases[alias] == key, alias
            aliases[alias] = key


def test_reasoning_arms_share_artifact_and_runtime_without_relabeling_baseline():
    registry = load_registry(ROOT / "models.yaml")
    key = "muse-glimmer-1.5-30b-q4k-lmstudio"
    base = registry.resolve(key)
    assert base.model.metadata["reasoning_policy"] == "native-template-default"
    assert "XHigh" in base.model.metadata["display_name"]
    for level in ("low", "medium", "high"):
        arm = registry.resolve(f"{key}-thinking-{level}")
        assert arm.effective_model_id == base.effective_model_id
        assert arm.model.artifact == base.model.artifact
        assert arm.model.metadata["chat_controls"] == {"reasoning_effort": level}


def test_custom_strength_arms_share_artifact_and_keep_native_arms_immutable():
    registry = load_registry(ROOT / "models.yaml")
    key = "muse-glimmer-1.5-30b-q4k-lmstudio"
    base = registry.resolve(key)
    for level, strength in (("low", 32), ("medium", 64), ("medium", 128)):
        arm = registry.resolve(f"{key}-thinking-{level}-{strength}")
        assert arm.effective_model_id == base.effective_model_id
        assert arm.model.artifact == base.model.artifact
        assert arm.model.metadata["chat_controls"] == {"reasoning_strength": strength}
        native = registry.resolve(f"{key}-thinking-{level}")
        assert native.model.metadata["chat_controls"] == {"reasoning_effort": level}


def test_medium_128_control_is_an_opt_in_strength_not_token_cap():
    entry = yaml.safe_load(
        (ROOT / "korgis-muse-glimmer.yaml").read_text()
    )["models"]["muse-glimmer-1.5-30b-q4k-lmstudio"]
    controls = entry["reasoning_controls"]
    assert controls["system_strength_values"] == [32, 64, 128, 256, 512]
    assert controls["budget_supported"] is False
