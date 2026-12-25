"""Offline regression for typed provider failures (no API calls)."""
import importlib.util
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

path = Path(__file__).resolve().parents[1] / "src/model_capability_bench/inference_failures.py"
spec = importlib.util.spec_from_file_location("inference_failures", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def result(kind=None, status=None, details=None):
    return SimpleNamespace(
        error=None if kind is None else SimpleNamespace(
            kind=kind, message="test error", details=details or {},
        ),
        metadata={} if status is None else {"provider_http_status": status},
    )


class TechnicalInferenceFailureTests(unittest.TestCase):
    def record(self, inference):
        evidence = Mock()
        classified = module.record_technical_inference_failure(
            inference, evidence, "case-1", 1, metadata={"model_key": "test"},
        )
        return classified, evidence

    def test_confirmed_backend_error_is_technical(self):
        classified, evidence = self.record(result("provider", 500))
        self.assertTrue(classified)
        _, kwargs = evidence.fail_case.call_args
        self.assertEqual(kwargs["stage"], "provider")
        self.assertEqual(kwargs["metadata"]["provider_http_status"], 500)
        self.assertEqual(kwargs["metadata"]["provider_error_kind"], "provider")

    def test_success_and_model_parse_error_remain_evaluable(self):
        for inference in (result(), result("invalid_response"), result("provider")):
            with self.subTest(inference=inference):
                classified, evidence = self.record(inference)
                self.assertFalse(classified)
                evidence.fail_case.assert_not_called()

    def test_transport_timeout_auth_and_configuration(self):
        for kind in ("transport", "timeout", "authentication", "configuration"):
            with self.subTest(kind=kind):
                classified, evidence = self.record(result(kind))
                self.assertTrue(classified)
                evidence.fail_case.assert_called_once()

    def test_transport_details_can_also_prove_http_error(self):
        classified, evidence = self.record(result("provider", details={"status_code": 429}))
        self.assertTrue(classified)
        self.assertEqual(evidence.fail_case.call_args.kwargs["metadata"]["provider_http_status"], 429)

    def test_legacy_connection_failure_requires_explicit_sdk_type_and_no_output(self):
        record = {"error_kind": "provider", "error_message": "APIConnectionError: Connection error.",
                  "valid": False, "raw_output": None, "normalized_output": None}
        self.assertTrue(module.is_legacy_openai_connection_failure(record))
        self.assertTrue(module.is_legacy_openai_connection_failure({
            **record, "error_message": "APITimeoutError: Request timed out.",
        }))
        for override in (
            {"error_kind": "invalid_response"}, {"error_message": "RuntimeError: provider error"},
            {"valid": True}, {"raw_output": {"answer": "wrong"}}, {"normalized_output": {}},
        ):
            self.assertFalse(module.is_legacy_openai_connection_failure({**record, **override}))
        missing = dict(record)
        missing.pop("raw_output")
        self.assertFalse(module.is_legacy_openai_connection_failure(missing))

    def test_sdk_status_is_retained_and_untyped_values_ignored(self):
        exc = RuntimeError("internal detail")
        for value in (500, 400, True, 200, "500", None):
            exc.status_code = value
            expected = {"provider_http_status": value} if value in (400, 500) else {}
            self.assertEqual(module.provider_http_error_metadata(exc), expected)

if __name__ == "__main__":
    unittest.main()
