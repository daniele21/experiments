from pathlib import Path

import pytest
import yaml
from benchmark_core import load_registry, preflight_models

ROOT = Path(__file__).resolve().parents[1]
SHA256 = "fd6c4ab8bad7bd626b70c14fe139818b2501c54ced96130672afc01aed8ec079"


@pytest.mark.parametrize("key,thinking", [("loyal-6gb", False), ("loyal-6gb-thinking", True)])
def test_loyal_registry_matches_dedicated_korgis_overlay(key, thinking):
    registry = load_registry(ROOT / "models.yaml")
    item = registry.resolve(key)
    entry = yaml.safe_load((ROOT / "korgis-loyal.yaml").read_text())["models"][key]
    assert item.runtime.lifecycle == "managed"
    assert item.provider.provider_key == "korgis"
    assert item.effective_model_id == key
    assert item.model.model_id == entry["model_id"] == "LoyalAI/loyal-6gb"
    assert item.model.parameters_b == 26.9
    assert item.model.artifact.quantization == entry["quantization"] == "TQ1_0"
    assert item.model.artifact.size_bytes == 6_163_839_520
    assert item.model.artifact.metadata["sha256"] == entry["sha256"] == SHA256
    assert item.model.metadata["chat_controls"]["enable_thinking"] is thinking
    assert entry["params"]["enable_thinking"] is thinking
    assert entry["params"]["llama_server_bin_env"] == "LOYAL_LLAMA_SERVER_BIN"
    assert entry["params"]["llama_server_gpu_layers"] == "all"
    assert entry["params"]["llama_server_fit"] is False
    assert entry["params"]["ctx_size"] == 8192
    assert entry["params"]["max_concurrent_requests"] == 1
    assert preflight_models(registry, registry.select(model_keys=[key]),
                            {"KORGIS_BASE_URL": "http://127.0.0.1:1235/v1"}).ok
