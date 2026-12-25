"""Model-card policy contract; deterministic source-owned Mac CI."""
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


cards = load_module("model_card_sampling", ROOT / "src" / "model_capability_bench" / "model_card_sampling.py")
qualifier = load_module("qualifier", ROOT / "scripts" / "qualify_qwen_reasoning_budget.py")
with patch.dict(sys.modules, {"qualify_qwen_reasoning_budget": qualifier}):
    loyal = load_module("loyal_qualifier", ROOT / "scripts" / "qualify_loyal_reasoning_budget.py")


class ModelCardSamplingTest(unittest.TestCase):
    def test_qwen_thinking_and_instruct_differ(self):
        on, provenance = cards.resolve_card_sampling(ROOT, ("qwen3.8-27b-ud-q4km-compare-on",))
        off, _ = cards.resolve_card_sampling(ROOT, ("qwen3.8-27b-ud-q4km-compare-off",))
        self.assertEqual(on, {"temperature": 1.0, "top_p": .95, "top_k": 20,
                              "min_p": 0.0, "presence_penalty": 0.0, "repeat_penalty": 1.0})
        self.assertEqual((off["temperature"], off["presence_penalty"]), (.7, 1.5))
        self.assertEqual(provenance["model_card_profile"]["source"], "https://huggingface.co/Qwen/Qwen3.8-27B")
        self.assertNotIn("reasoning_budget", on)
        self.assertNotIn("max_output_tokens", on)

    def test_qwen35_small_instruct_different_from_large(self):
        small, _ = cards.resolve_card_sampling(ROOT, ("qwen3.5-2b-q4km-compare-off",))
        large, _ = cards.resolve_card_sampling(ROOT, ("qwen3.5-9b-q4km-compare-off",))
        self.assertEqual((small["temperature"], small["top_p"], small["presence_penalty"]), (1., 1., 2.))
        self.assertEqual((large["temperature"], large["top_p"], large["presence_penalty"]), (.7, .8, 1.5))

    def test_muse_missing_params_not_invented(self):
        settings, provenance = cards.resolve_card_sampling(ROOT, ("muse-glimmer-1.5-30b-q4k-lmstudio-thinking-low-32",))
        self.assertEqual(settings, {"temperature": 1., "top_p": .95, "top_k": 64})
        self.assertIn("presence_penalty", provenance["model_card_profile"]["unspecified_settings"])

    def test_muse_medium_128_preserves_publisher_profile_and_existing_arms(self):
        old = "muse-glimmer-1.5-30b-q4k-lmstudio-thinking-medium-64"
        new = "muse-glimmer-1.5-30b-q4k-lmstudio-thinking-medium-128"
        self.assertEqual(cards.resolve_card_sampling(ROOT, (old,)),
                         cards.resolve_card_sampling(ROOT, (new,)))
        settings, _ = cards.resolve_card_sampling(ROOT, (new,))
        self.assertEqual(settings, {"temperature": 1., "top_p": .95, "top_k": 64})

    def test_qwen4_native_card_exact_supported_parameters_and_distinct_arms(self):
        expected = {"temperature": 1., "top_p": .95, "top_k": 20,
                    "min_p": 0., "presence_penalty": 0.}
        keys = ["qwen4-35b-a3b-native-static2-" + mode for mode in ("low", "high", "xhigh")]
        for key in keys:
            settings, provenance = cards.resolve_card_sampling(ROOT, (key,))
            self.assertEqual(settings, expected)
            profile = provenance["model_card_profile"]
            self.assertEqual(profile["source"], "https://huggingface.co/Qwen/Qwen4-35B-A3B")
            self.assertEqual(profile["publisher_neutral_unsupported_settings"], {"repeat_penalty": 1.0})
            self.assertNotIn("repeat_penalty", settings)
            self.assertNotIn("reasoning_effort", settings)
        self.assertEqual(cards.resolve_card_sampling(ROOT, (keys[0],)),
                         cards.resolve_card_sampling(ROOT, (keys[2],)))
        with self.assertRaisesRegex(ValueError, "No reviewed"):
            cards.resolve_card_sampling(ROOT, ("qwen4-35b-a3b-native-static2-medium",))

    def test_loyal_publisher_settings_and_per_profile_date(self):
        for key in ("loyal-6gb", "loyal-6gb-thinking"):
            settings, provenance = cards.resolve_card_sampling(ROOT, (key,))
            self.assertEqual(settings, {"temperature": 1.0, "top_p": .95,
                                        "top_k": 20, "min_p": 0.0, "presence_penalty": 1.5})
            profile = provenance["model_card_profile"]
            self.assertEqual(profile["source"], "https://huggingface.co/LoyalAI/loyal-6gb")
            self.assertEqual(profile["retrieved_on"], "2026-12-24")
            self.assertEqual(profile["unspecified_settings"], ["repeat_penalty"])
            self.assertNotIn("reasoning_budget", settings)
        _, qwen = cards.resolve_card_sampling(ROOT, ("qwen3.8-27b-ud-q4km-compare-on",))
        self.assertEqual(qwen["model_card_profile"]["retrieved_on"], "2026-12-23")

    def test_loyal_native_and_korgis_request_keys_are_distinct(self):
        settings, provenance = loyal.card_sampling()
        self.assertEqual((settings, provenance), cards.resolve_card_sampling(ROOT, ("loyal-6gb-thinking",)))
        native = loyal.payload_for("native", "native-alias", settings, 64)
        self.assertEqual(native["reasoning_budget_tokens"], 64)
        self.assertEqual(native["chat_template_kwargs"], {"enable_thinking": True})
        self.assertNotIn("reasoning_budget", native)
        self.assertEqual(native["model"], "native-alias")
        korgis = loyal.payload_for("korgis", "native-alias", settings, 64)
        self.assertEqual(korgis["reasoning_budget"], 64)
        self.assertTrue(korgis["show_thinking"])
        self.assertNotIn("reasoning_budget_tokens", korgis)
        baseline = loyal.payload_for("native", "native-alias", settings, None)
        self.assertNotIn("reasoning_budget_tokens", baseline)

    def test_loyal_stress_prompt_is_identical_at_both_boundaries(self):
        settings, _ = loyal.card_sampling()
        for via in ("native", "korgis"):
            baseline = loyal.payload_for(via, "native-alias", settings, None, prompt=loyal.STRESS_PROMPT)
            capped = loyal.payload_for(via, "native-alias", settings, 512, prompt=loyal.STRESS_PROMPT)
            self.assertEqual(baseline["messages"], capped["messages"])
            self.assertEqual(capped["messages"][0]["content"], loyal.STRESS_PROMPT)
            self.assertNotEqual(loyal.STRESS_PROMPT, loyal.PROMPT)

    def test_loyal_korgis_requires_advertised_budget(self):
        health = {"ok": True, "backend": "llama_server", "model_key": loyal.MODEL,
                  "enable_thinking": True, "inference_cache_max_entries": 0}
        with self.assertRaisesRegex(ValueError, "does not advertise"):
            loyal.validate_health(health, "korgis")
        with self.assertRaisesRegex(ValueError, "Missing native runtime identity"):
            loyal.validate_health(health, "native")

    def test_no_unknown_alias_or_mixed_run_fallback(self):
        with self.assertRaisesRegex(ValueError, "No reviewed"):
            cards.resolve_card_sampling(ROOT, ("unknown",))
        with self.assertRaisesRegex(ValueError, "one model"):
            cards.resolve_card_sampling(ROOT, ("a", "b"))

    def test_config_identity_changes_with_sampling(self):
        settings, provenance = cards.resolve_card_sampling(ROOT, ("qwen3.8-27b-ud-q4km-compare-on",))
        first = cards.card_configuration_id({**settings, "reasoning_budget": 64}, provenance)
        second = cards.card_configuration_id({**settings, "reasoning_budget": 128}, provenance)
        self.assertNotEqual(first, second)
        self.assertTrue(first.startswith("model-card-"))

    def test_qualifier_same_card_and_budget(self):
        settings, provenance = qualifier.qualification_sampling("model-card")
        self.assertEqual((settings, provenance), cards.resolve_card_sampling(ROOT, ("qwen3.8-27b-ud-q4km-compare-on",)))
        self.assertEqual(qualifier.qualification_sampling("legacy"), ({}, {}))
        response = {"choices": [{"message": {"content": "100", "reasoning_content": "think"}, "finish_reason": "stop"}],
                    "usage": {"completion_tokens": 70}}
        with patch.object(qualifier, "http_json", return_value=response) as http:
            qualifier.probe(1235, 64, settings)
        request = http.call_args.args[2]
        self.assertEqual(request["temperature"], 1.)
        self.assertEqual(request["top_p"], .95)
        self.assertEqual(request["reasoning_budget"], 64)
        self.assertEqual(request["max_tokens"], 2048)
        self.assertFalse(request["stream"])

    def test_invalid_or_duplicate_assignment_fails_closed(self):
        with self.assertRaises(ValueError):
            cards.validate_settings({"temperature": float("nan")})
        with self.assertRaises(ValueError):
            cards.validate_settings({"reasoning_budget": 64})
        registry = json.loads((ROOT / "model-card-sampling.json").read_text())
        profile = dict(registry["profiles"][0])
        profile["id"] = "duplicate-alias"
        registry["profiles"].append(profile)
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path / "model-card-sampling.json").write_text(json.dumps(registry))
            with self.assertRaisesRegex(ValueError, "Duplicate"):
                cards.load_card_profiles(path)
