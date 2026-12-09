from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest

from guarded_loader import Refusal, trace_requested
from native_trace import summarize_public_trace
from test_native_trace import fixture


class PublicTraceTests(unittest.TestCase):
    def test_strict_scope(self):
        args = dict(command="guarded-infer", profile="pipeline-2w",
                    require_single_runner=True, capture_public_trace=True)
        self.assertTrue(trace_requested(SimpleNamespace(**args)))
        self.assertTrue(trace_requested(SimpleNamespace(**(args | {"memory_policy":"reclaim-aware"}))))
        for key, value in (("command", "guarded-load"), ("profile", "prefill-compact"),
                           ("comparison", "document"), ("memory_policy", "reclaim-sweep"),
                           ("require_single_runner", False), ("prefill_strategy", "chunked")):
            with self.assertRaises(Refusal):
                trace_requested(SimpleNamespace(**(args | {key: value})))
        self.assertFalse(trace_requested(SimpleNamespace()))

    def test_summary_does_not_export_routes(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "trace.mct"
            path.write_bytes(fixture())
            result = summarize_public_trace(path)
            self.assertEqual(result["records"], 2)
            self.assertEqual(result["routes"], 6)
            self.assertEqual(len(result["results"]), 16)
            self.assertTrue(any(row["policy"] == "native-class-lru-approx" for row in result["results"]))
            self.assertFalse(result["actual_slots_verified"])
            self.assertNotIn("experts", result)
            path.write_bytes(b"bad")
            with self.assertRaises(ValueError):
                summarize_public_trace(path)
