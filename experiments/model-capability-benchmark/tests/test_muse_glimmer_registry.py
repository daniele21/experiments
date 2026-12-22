from pathlib import Path

import yaml
from benchmark_core import load_registry, preflight_models

ROOT = Path(__file__).resolve().parents[1]
KEY = "muse-glimmer-1.5-30b-q4k"
SHA256 = "ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91"


def test_muse_glimmer_registry_matches_official_text_artifact():
    registry = load_registry(ROOT / "models.yaml")
    item = registry.resolve(KEY)
    entry = yaml.safe_load(
        (ROOT / "korgis-muse-glimmer.yaml").read_text()
    )["models"][KEY]
    assert item.runtime.lifecycle == "managed"
    assert item.effective_model_id == KEY
    assert item.model.model_id == entry["model_id"] == "meta-models/Muse-Glimmer-1.5-30B"
    artifact = item.model.artifact
    assert artifact.quantization == entry["quantization"] == "Q4_K"
    assert artifact.size_bytes == 15_686_273_440
    assert artifact.metadata["sha256"] == entry["sha256"] == SHA256
    assert artifact.metadata["filename"] == entry["filename"]
    assert entry["thinking_mode"] == "always"
    assert entry["params"]["ctx_size"] == 8192
    assert entry["params"]["max_concurrent_requests"] == 1
    assert entry["params"]["llama_server_min_build"] == 13501
    assert item.model.metadata["speculative_decoding"] is False
    assert preflight_models(registry, registry.select(model_keys=[KEY]),
                            {"KORGIS_BASE_URL": "http://127.0.0.1:1235/v1"}).ok
