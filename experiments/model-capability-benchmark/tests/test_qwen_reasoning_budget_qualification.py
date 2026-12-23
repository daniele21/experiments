"""Pure deterministic tests; no model, network or prompt execution required."""
import importlib.util
from pathlib import Path
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "qualify_qwen_reasoning_budget.py"
spec = importlib.util.spec_from_file_location("qualify_qwen_reasoning_budget", SCRIPT)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def row(budget=None, total=800, exact=None, final=True, reasoning=True, finish="stop"):
    return {"budget": budget, "completion_tokens": total, "reasoning_tokens": exact,
            "short_final_answer": final, "reasoning_present": reasoning, "finish_reason": finish}


class QualificationTest(unittest.TestCase):
    def test_overlay_is_explicit_and_scoped_to_thinking_alias(self):
        root = SCRIPT.parents[1]
        # A dependency-free static contract, suitable for the bounded Mac CI lane.
        # The actual registry merge is also checked with Korgis's parser separately.
        base = (root / "korgis-qwen38.yaml").read_text()
        candidate = (root / "korgis-qwen38-reasoning-budget.yaml").read_text()
        fields = "\n".join(line for line in candidate.splitlines() if line and not line.startswith("#"))
        self.assertEqual(fields, f"models:\n  {probe.MODEL}:\n    reasoning_controls:\n      budget_supported: true")
        self.assertIn(f"  {probe.MODEL}:\n", base)
        self.assertNotIn("reasoning_controls:", base)

    def test_exact_counter(self):
        self.assertEqual(probe.classify(row(exact=700), row(64, 69, 64))[0], "pass_measured")
        self.assertEqual(probe.classify(row(exact=700), row(64, 75, 65))[0], "fail")

    def test_behavioral_bound_does_not_invent_counter(self):
        point = row(64, 81)
        self.assertEqual(probe.classify(row(), point)[0], "pass_behavioral")
        self.assertIsNone(point["reasoning_tokens"])
        self.assertEqual(probe.classify(row(), row(64, 120))[0], "fail")

    def test_baseline_must_stress_budget(self):
        self.assertEqual(probe.classify(row(total=90), row(64, 81))[0], "inconclusive")
        self.assertEqual(probe.classify(row(reasoning=False), row(64, 81))[0], "inconclusive")

    def test_final_answer_must_survive(self):
        self.assertEqual(probe.classify(row(), row(64, 68, final=False))[0], "fail")
        self.assertEqual(probe.classify(row(), row(64, 68, finish="length"))[0], "fail")

    def test_missing_and_invalid_token_counters(self):
        self.assertEqual(probe.classify(row(), row(64, None))[0], "inconclusive")
        self.assertEqual(probe.classify(row(), row(64, 20, 64))[0], "inconclusive")
        self.assertEqual(probe.classify(row(), row(64, 30, 0))[0], "inconclusive")
        self.assertIsNone(probe.nonnegative_int(True))

    def test_response_separates_reasoning_and_answer(self):
        data = {"choices": [{"message": {"content": "42", "reasoning_content": "reasoning"},
                              "finish_reason": "stop"}], "usage": {"completion_tokens": 30}}
        result = probe.summarize(data, 32)
        self.assertTrue(result["short_final_answer"])
        self.assertTrue(result["reasoning_present"])
        self.assertIsNone(result["reasoning_tokens"])

    def test_health_rejects_non_candidate_before_hash(self):
        with self.assertRaisesRegex(ValueError, "exact Qwen"):
            probe.validate_health({"ok": True, "backend": "llama_server", "model_key": "another"})
        with self.assertRaisesRegex(ValueError, "both Qwen"):
            probe.validate_health({"ok": True, "backend": "llama_server", "model_key": probe.MODEL})
        with self.assertRaisesRegex(ValueError, "cache"):
            probe.validate_health({"ok": True, "backend": "llama_server", "model_key": probe.MODEL,
                                   "enable_thinking": True, "reasoning_controls": {"budget_supported": True}})


if __name__ == "__main__":
    unittest.main()
