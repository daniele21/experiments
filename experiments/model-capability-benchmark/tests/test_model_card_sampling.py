"""Model-card policy contract; deterministic source-owned Mac CI."""
import importlib.util
import json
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
