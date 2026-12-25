"""Small offline tests of the real-runtime probe's fail-closed gates."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import qualify_qwen4_native_efforts as probe


class QualificationTest(unittest.TestCase):
    def test_strict_manifest_required(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "manifest.json"
            for policy in ("warning_override", None, "strict"):
                path.write_text(json.dumps({"status": "running", "memory_policy": policy}))
                if policy == "strict":
                    self.assertEqual(probe.guarded_manifest(path)["memory_policy"], policy)
                else:
                    with self.assertRaises(ValueError):
                        probe.guarded_manifest(path)

    def test_warning_override_requires_explicit_opt_in(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "manifest.json"
            path.write_text(json.dumps({"status": "running", "memory_policy": "warning_override"}))
            with self.assertRaises(ValueError):
                probe.guarded_manifest(path)
            self.assertEqual(probe.guarded_manifest(path, allow_memory_warnings=True)["memory_policy"],
                             "warning_override")
            for policy in (None, "unknown"):
                path.write_text(json.dumps({"status": "running", "memory_policy": policy}))
                with self.assertRaises(ValueError):
                    probe.guarded_manifest(path, allow_memory_warnings=True)
            path.write_text(json.dumps({"status": "stopped_error", "memory_policy": "warning_override"}))
            with self.assertRaises(ValueError):
                probe.guarded_manifest(path, allow_memory_warnings=True)

    def test_exact_arm_and_card_required(self):
        for mode in probe.MODES:
            model = SimpleNamespace(effective_model_id="qwen4-35b-a3b-reasoner",
                                    model=SimpleNamespace(metadata={
                                        "native_profile": "static2", "comparison_thinking": mode,
                                        "chat_controls": {"think": True, "presence_penalty": 0,
                                                          "reasoning_effort": mode}}))
            probe.review_arm(mode, model, probe.EXPECTED_SETTINGS)
            with self.assertRaises(ValueError):
                probe.review_arm(mode, model, {**probe.EXPECTED_SETTINGS, "repeat_penalty": 1.})
            with self.assertRaises(ValueError):
                probe.review_arm("medium", model, probe.EXPECTED_SETTINGS)

    def test_no_reasoning_count_required_or_inferred_on_clean_completion(self):
        result = SimpleNamespace(
            normalized_output={"answer": 42}, usage=SimpleNamespace(output_tokens=9),
            metadata={"thinking_mode_requested": "xhigh", "finish_reason": "stop",
                      "reasoning_tokens_reported": None, "reasoning_content_present": None,
                      "reasoning_budget_enforced": False}, valid=True, latency_ms=180,
        )
        point = probe.summarize_result("xhigh", result)
        self.assertTrue(probe.qualified(point))
        self.assertIsNone(point["reasoning_tokens"])
        for override in ({"recorded_effort": "high"}, {"finish_reason": "length"},
                         {"expected_answer": False}, {"reasoning_budget_enforced": True}):
            self.assertFalse(probe.qualified({**point, **override}))


if __name__ == "__main__":
    unittest.main()
