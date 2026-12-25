from pathlib import Path

import yaml
from benchmark_core import load_registry
from model_capability_bench.model_card_sampling import resolve_card_sampling

ROOT = Path(__file__).resolve().parents[1]
KEY = "gemma-4-26b-a4b-qat-q4_0-thinking"


def test_gemma_registry_matches_text_only_korgis_overlay_and_card():
    model = load_registry(ROOT / "models.yaml").resolve(KEY)
    entry = yaml.safe_load((ROOT / "korgis-gemma4-qat.yaml").read_text())["models"][KEY]
    settings, provenance = resolve_card_sampling(ROOT, (KEY,))
    assert model.provider.provider_key == "korgis"
    assert model.runtime.lifecycle == "managed"
    assert model.effective_model_id == KEY
    assert model.model.model_id == entry["model_id"]
    assert model.model.artifact.size_bytes == 14_439_363_264
    assert model.model.artifact.quantization == entry["quantization"] == "QAT-Q4_0"
    assert model.model.artifact.metadata["sha256"] == entry["sha256"]
    assert model.model.artifact.metadata["filename"] == entry["filename"]
    assert model.model.metadata["chat_controls"] == {"enable_thinking": True, "show_thinking": True}
    assert entry["reasoning_controls"]["budget_supported"] is True
    assert entry["params"]["ctx_size"] == 8192
    assert entry["params"]["force_json"] is False
    assert "mmproj_path" not in entry["params"]
    assert settings == {"temperature": 1.0, "top_p": 0.95, "top_k": 64}
    assert all(entry["params"]["default_"+name] == value for name, value in settings.items())
    assert provenance["model_card_profile"]["unspecified_settings"] == [
        "min_p", "presence_penalty", "repeat_penalty"
    ]
