from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import qualify_muse_reasoning_strength as probe


class MuseStrengthQualificationTest(unittest.TestCase):
    def test_exact_native_directive_preserves_task_and_rejects_default_injection(self):
        for strength in (64, 128, 256):
            rendered = {"prompt": probe.messages(strength)[0]["content"] + "\n" + probe.PROMPT}
            probe.validate_render(rendered, strength)
            with self.assertRaises(ValueError):
                probe.validate_render({"prompt": rendered["prompt"] + "\nReasoning strength: 512."}, strength)
        with self.assertRaises(ValueError):
            probe.validate_render({"prompt": probe.PROMPT + " Reasoning strength: 128."}, 128)

    def test_payloads_use_same_card_but_never_token_cap(self):
        settings, _ = probe.card_sampling()
        self.assertEqual(settings, {"temperature": 1., "top_p": .95, "top_k": 64})
        native = probe.payload_for("native", "native-model", settings)
        korgis = probe.payload_for("korgis", "native-model", settings)
        self.assertIn("Reasoning strength: 128.", native["messages"][0]["content"])
        self.assertEqual(korgis["messages"], probe.messages())
        self.assertEqual(korgis["reasoning_strength"], 128)
        for payload in (native, korgis):
            self.assertNotIn("reasoning_budget", payload)
            self.assertNotIn("reasoning_budget_tokens", payload)
            self.assertEqual(payload["max_tokens"], 2048)
            self.assertEqual(payload["temperature"], 1.)
            self.assertEqual(payload["top_k"], 64)
            self.assertEqual(payload["seed"], 42)

    def test_clean_completion_can_exceed_strength(self):
        body = {"choices": [{"finish_reason": "stop", "message": {
            "content": "410", "reasoning_content": "worked arithmetic"}}],
            "usage": {"completion_tokens": 207}}
        point = probe.completion_evidence(body)
        self.assertTrue(probe.completion_qualified(point))
        self.assertIsNone(point["reasoning_tokens"])
        self.assertFalse(probe.completion_qualified({**point, "finish_reason": "length"}))
        self.assertFalse(probe.completion_qualified({**point, "reasoning_tokens": 208}))

    def test_korgis_must_advertise_strength_not_budget(self):
        health = {"ok": True, "backend": "llama_server", "model_key": probe.MODEL,
                  "enable_thinking": True, "inference_cache_max_entries": 0}
        with self.assertRaisesRegex(ValueError, "does not advertise"):
            probe.validate_health(health, "korgis")
        with self.assertRaisesRegex(ValueError, "Missing native runtime identity"):
            probe.validate_health(health, "native")


if __name__ == "__main__":
    unittest.main()
