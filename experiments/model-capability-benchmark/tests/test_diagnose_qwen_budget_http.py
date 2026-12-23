"""Deterministic diagnostic matrix tests: no model, HTTP server or SDK needed."""
import importlib.util
import io
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

path = Path(__file__).resolve().parents[1] / "scripts/diagnose_qwen_budget_http.py"
spec = importlib.util.spec_from_file_location("diagnose_qwen_budget_http", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class DiagnosticTests(unittest.TestCase):
    def test_change_key_is_single_difference_and_non_mutating(self):
        wire = {"messages": [{"content": "synthetic sample"}], "temperature": 1., "reasoning_budget_tokens": 64}
        candidate = module.change_key(wire, "temperature", 0.)
        self.assertEqual(module.differences(wire, candidate), ["temperature"])
        self.assertEqual(wire["temperature"], 1.)
        self.assertEqual(module.differences(candidate, module.change_key(candidate, "temperature")), ["temperature"])

    def test_historical_control_keeps_prompt_budget_seed_and_limit(self):
        wire = {"messages": [{"content": "sample"}], "seed": 42, "max_tokens": 2048,
                "reasoning_budget_tokens": 64, "temperature": 1., "top_p": 0.95, "min_p": 0., "repeat_penalty": 1.,
                "presence_penalty": 0., "frequency_penalty": 0.}
        control = module.historical_control(wire)
        self.assertEqual(module.differences(wire, control), ["frequency_penalty", "min_p", "presence_penalty", "repeat_penalty", "temperature", "top_p"])
        self.assertEqual(control["top_p"], 0.8)
        self.assertEqual(control["messages"], wire["messages"])
        self.assertEqual(control["max_tokens"], 2048)
        self.assertEqual(control["reasoning_budget_tokens"], 64)

    def test_capture_only_never_contacts_korgis(self):
        wire = {"model": module.ALIAS, "reasoning_budget": 64}
        with patch.object(module, "capture_mcb_wire", return_value=(wire, {})), \
                patch.object(module.sys, "argv", ["diagnose", "--capture-only"]), \
                patch.object(module, "must_http") as request, \
                patch.object(module, "emit") as emit:
            self.assertEqual(module.main(), 0)
        request.assert_not_called()
        self.assertEqual(emit.call_args.args[0]["stage"], "mcb_wire")

    def test_http_reads_native_error_body_and_caps_it(self):
        err = HTTPError("http://127.0.0.1:8092", 500, "Internal Server Error", None,
                        io.BytesIO(b"native body" + b"x" * 6000))
        with patch.object(module.OPENER, "open", side_effect=err):
            status, body, _ = module.http(8092, "/v1/chat/completions", {"messages": []})
        self.assertEqual(status, 500)
        self.assertTrue(body["error_body"].startswith("native body"))
        self.assertEqual(len(body["error_body"]), module.MAX_ERROR_BYTES)
        self.assertTrue(body["truncated"])

    def test_connection_error_identifies_url_and_cause_without_payload(self):
        err = URLError(ConnectionRefusedError(61, "Connection refused"))
        with patch.object(module.OPENER, "open", side_effect=err):
            with self.assertRaises(module.LocalConnectionError) as raised:
                module.http(1235, "/health")
        self.assertIn("GET http://127.0.0.1:1235/health", str(raised.exception))
        self.assertIn("ConnectionRefusedError", str(raised.exception))
        with patch.object(module.OPENER, "open", side_effect=TimeoutError("timed out")):
            with self.assertRaises(module.LocalConnectionError) as raised:
                module.http(1235, "/api/v1/models/activate", {"private": "do not log"})
        self.assertIn("POST http://127.0.0.1:1235/api/v1/models/activate", str(raised.exception))
        self.assertNotIn("do not log", str(raised.exception))

    def test_success_summary_never_prints_reasoning_or_answer(self):
        body = {"choices": [{"finish_reason": "stop", "message": {
            "content": '{"answer":1}', "reasoning_content": "do not log"}}], "usage": {"completion_tokens": 73}}
        result = module.summary(200, body, 1, {"answer": 1})
        self.assertTrue(result["expected_json_match"])
        self.assertTrue(result["reasoning_present"])
        self.assertEqual(result["completion_tokens"], 73)
        self.assertNotIn("do not log", str(result))

    def test_display_filters_private_fields(self):
        wire = {"messages": [{"content": "sample"}], "model": "/private/model", "temperature": 1.0}
        self.assertEqual(module.safe_settings(wire), {"temperature": 1.})


if __name__ == "__main__":
    unittest.main()
