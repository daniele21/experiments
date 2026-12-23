"""Deterministic telemetry and monitor tests; no actual model/HTTP requests."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
# Load the independent monitor module without importing MCB's dataset/runtime
# dependencies: the source-owned Mac runner lane intentionally has no deps.
monitor_spec = importlib.util.spec_from_file_location(
    "qualification_monitor", ROOT / "src" / "model_capability_bench" / "qualification_monitor.py")
monitor = importlib.util.module_from_spec(monitor_spec)
monitor_spec.loader.exec_module(monitor)
MODEL = monitor.MODEL
decoded_tokens = monitor.decoded_tokens
discover_qualifications = monitor.discover_qualifications
render_qualification = monitor.render_qualification

SCRIPT = ROOT / "scripts" / "qualify_qwen_reasoning_budget.py"
spec = importlib.util.spec_from_file_location("qualify_qwen_reasoning_budget", SCRIPT)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


class QualificationMonitorTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.path = self.root / "scratch" / "campaign" / "qualification.progress.json"
        self.path.parent.mkdir(parents=True)
        self.now = time.time()
        self.state = {
            "schema_version": 1, "campaign": "campaign", "suite": "advanced", "profile": "smoke",
            "model_key": MODEL, "pid": os.getpid(), "port": 1235,
            "phase": "budget", "status": "not_run", "budgets": [64, 128], "current_budget": 64,
            "started_at": self.now - 30, "step_started_at": self.now - 10,
            "baseline": {"completion_tokens": 900, "reasoning_tokens": None, "elapsed_seconds": 19},
            "points": [], "updated_at": self.now,
        }
        self.responses = {
            (1235, "/health"): {"ok": True, "backend": "llama_server", "model_key": MODEL, "llama_server_port": 8092},
            (1235, "/status"): {"default_model": MODEL, "models": {MODEL: {
                "active_requests": 1, "max_concurrent_requests": 1, "tokens_generated": 9999}}},
            (8092, "/slots"): [{"is_processing": True, "id_task": 19, "next_token": {"n_decoded": 42}}],
        }

    def get(self, port, path):
        return self.responses[(port, path)]

    def write(self):
        probe.publish_progress(self.path.parent / "qualification.json", self.state)

    def test_native_counter_is_not_korgis_chunks_or_reasoning(self):
        self.write()
        self.assertEqual(decoded_tokens(self.state, self.now, self.get), 42)
        view = render_qualification(self.path, self.state, self.now, self.get)
        self.assertIn("1/3 probes", view)
        self.assertIn("Native decoded tokens (live): 42", view)
        self.assertIn("combined, not reasoning-only", view)
        self.assertNotIn("9999", view)
        self.assertIn("Budget 128", view)
        self.assertEqual(discover_qualifications(self.root)[0][1], self.state)

    def test_ambiguous_missing_or_idle_slot_has_no_counter(self):
        model = self.responses[(1235, "/status")]["models"][MODEL]
        model["active_requests"] = 2
        self.assertIsNone(decoded_tokens(self.state, self.now, self.get))
        model["active_requests"] = 1
        self.responses[(8092, "/slots")][0]["is_processing"] = False
        self.assertIsNone(decoded_tokens(self.state, self.now, self.get))
        def offline(*args):
            raise OSError("no slots endpoint")
        self.assertIsNone(decoded_tokens(self.state, self.now, offline))

    def test_changed_probe_discards_sample(self):
        self.write()
        old = dict(self.state)
        self.state["phase"] = "between_probes"
        self.write()
        view = render_qualification(self.path, old, self.now, self.get)
        self.assertIn("Native decoded tokens (live): --", view)

    def test_finished_or_interrupted_does_not_poll(self):
        self.state.update(phase="finished", status="fail_or_inconclusive",
                          points=[{"budget": 64, "status": "fail", "completion_tokens": 100}])
        self.write()
        def unexpected(*args):
            self.fail("finished qualification must not poll")
        view = render_qualification(self.path, self.state, self.now, unexpected)
        self.assertIn("2/3 probes", view)
        self.assertIn("blocked by qualification", view)
        self.state.update(phase="budget", pid=0)
        self.assertIn("interrupted/stale", render_qualification(self.path, self.state, self.now, unexpected))

    def test_progress_transitions_keep_final_evidence(self):
        output = self.path.parent / "qualification.json"
        stages = []
        def check_probe(port, budget):
            current = json.loads(self.path.read_text())
            stages.append((current["phase"], current["current_budget"]))
            self.assertEqual(current["status"], "not_run")
            return {"budget": budget, "completion_tokens": 1000 if budget is None else budget + 5,
                    "reasoning_tokens": None, "reasoning_present": True,
                    "short_final_answer": True, "finish_reason": "stop"}
        with patch.object(probe, "validate_health", return_value="verified"), \
             patch.object(probe, "http_json", return_value={}), \
             patch.object(probe, "probe", side_effect=check_probe), \
             patch("sys.argv", ["qualify", "--budgets", "64,128", "--output", str(output)]):
            self.assertEqual(probe.main(), 0)
        self.assertEqual(stages, [("baseline", None), ("budget", 64), ("budget", 128)])
        final = json.loads(output.read_text())
        self.assertEqual(final["status"], "pass_behavioral")
        self.assertEqual(json.loads(self.path.read_text())["phase"], "finished")
        self.assertEqual(json.loads(self.path.read_text())["points"], final["points"])

    def test_malformed_sidecar_ignored(self):
        self.path.write_text("{")
        self.assertEqual(discover_qualifications(self.root), [])
