"""Portable offline guard tests; full projector integration lives in test_advanced_suite."""
import importlib.util
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
def load_module(name, relative):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

admission = load_module("admission", "src/model_capability_bench/analytics/advanced_configurations.py")
sampling = load_module("sampling", "src/model_capability_bench/model_card_sampling.py")
CARD_MODULE = "model_capability_bench.model_card_sampling"

def fixture(budget=64):
    settings, metadata = sampling.resolve_card_sampling(ROOT, (admission.QWEN_MODEL,))
    inference = {**settings, "max_output_tokens": 2048, "reasoning_budget": budget}
    config = sampling.card_configuration_id(inference, {**metadata, "runtime": {}, "sweep_id": "reasoning-budget"})
    return {"model_key": admission.QWEN_MODEL, "model_signature": "original-model",
            "run_id": f"run-{budget}", "run_group": "final", "sweep_id": "reasoning-budget",
            "configuration_id": config, "inference_json": json.dumps(inference),
            "runtime_json": "{}", "sampling_json": json.dumps(metadata)}

def verify(row):
    with patch.dict(sys.modules, {CARD_MODULE: sampling}):
        return admission.verified_card(row)

class AdmissionTests(unittest.TestCase):
    def test_four_configurations_keep_original_identity_distinct(self):
        points = [verify(fixture(b)) for b in admission.REQUIRED_BUDGETS]
        self.assertTrue(all(points))
        self.assertEqual(len({p["model_signature"] for p in points}), 4)
        self.assertEqual({p["source_model_signature"] for p in points}, {"original-model"})
        self.assertEqual({p["reasoning_budget"] for p in points}, set(admission.REQUIRED_BUDGETS))

    def test_reject_legacy_forged_card_and_runtime(self):
        row = fixture()
        self.assertIsNone(verify({**row, "sampling_json": "{}"}))
        self.assertIsNone(verify({**row, "configuration_id": "made-up"}))
        self.assertIsNone(verify({**row, "runtime_json": '{"ctx_size":4096}'}))
        inference = json.loads(row["inference_json"])
        self.assertIsNone(verify({**row, "inference_json": json.dumps({**inference, "max_output_tokens": 4096})}))

    def test_alignment_preserves_source_signatures_and_rejects_mixed_or_partial(self):
        row = fixture()
        identity = verify(row)
        canonical = {f"cap-{i}": f"canonical-{i}" for i in range(5)}
        expected = {cap: {"signature": f"generation-{cap}", "sample_ids": {(cap, str(j)) for j in range(60)},
                          "primary_metric": "accuracy"} for cap in canonical}
        cells = [{**row, "capability_id": cap, "benchmark_signature": target["signature"],
                  "status": "COMPLETED", "sample_count": 60, "failure_count": 0,
                  "primary_value": .9, "primary_metric": "accuracy"}
                 for cap, target in expected.items()]
        aligned = admission.align_run(cells, identity, expected, canonical)
        self.assertEqual(len(aligned), 5)
        self.assertEqual(aligned[0]["source_benchmark_signature"], cells[0]["benchmark_signature"])
        self.assertNotEqual(aligned[0]["benchmark_signature"], cells[0]["benchmark_signature"])
        self.assertEqual(cells[0]["model_signature"], "original-model")
        for changed in ({"sample_count": 59}, {"benchmark_signature": "other"},
                        {"run_id": "another-run"}, {"failure_count": 1}, {"status": "PARTIAL"}):
            self.assertFalse(admission.align_run([{**cells[0], **changed}, *cells[1:]], identity, expected, canonical))
        self.assertFalse(admission.align_run(cells[:-1], identity, expected, canonical))

    def test_publication_requires_all_four_real_run_links_and_frontier_points(self):
        points = [{**verify(fixture(b)), "model_key": admission.QWEN_MODEL,
                   "quality_coverage_complete": True, "quality_coverage_capabilities": 5,
                   "observed_case_count": 300, "latency_p50_ms": b}
                  for b in admission.REQUIRED_BUDGETS]
        scope = {"decision": {"model_summaries": points}, "frontier": {"points": points}}
        bundle = {"overview": {"comparison_scopes": {"advanced": scope}},
                  "runs": {p["source_run_id"]: {"run": {"status": "COMPLETED"}} for p in points}}
        self.assertTrue(admission.campaign_coverage(bundle, "final")["coverage_ok"])
        self.assertFalse(admission.campaign_coverage(bundle, "different")["coverage_ok"])
        scope["frontier"] = {"points": points[:-1]}
        self.assertFalse(admission.campaign_coverage(bundle, "final")["coverage_ok"])
        scope["frontier"] = {"points": points}
        bundle["runs"].pop("run-512")
        self.assertFalse(admission.campaign_coverage(bundle, "final")["coverage_ok"])

if __name__ == "__main__":
    unittest.main()
