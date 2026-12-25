"""Portable offline guard tests; full projector integration lives in test_advanced_suite."""
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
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

def fixture(budget=64, model_key=admission.QWEN_MODEL):
    settings, metadata = sampling.resolve_card_sampling(ROOT, (model_key,))
    inference = dict(settings) if budget is None else {**settings, "max_output_tokens": 2048, "reasoning_budget": budget}
    sweep = None if budget is None else "reasoning-budget"
    identity_metadata = metadata if budget is None else {**metadata, "runtime": {}, "sweep_id": sweep}
    config = sampling.card_configuration_id(inference, identity_metadata)
    return {"model_key": model_key, "model_signature": "original-model",
            "run_id": f"run-{budget}", "run_group": "final", "sweep_id": sweep,
            "experiment_kind": "standard" if budget is None else "sensitivity",
            "configuration_id": config, "inference_json": json.dumps(inference),
            "runtime_json": "{}", "sampling_json": json.dumps(metadata)}

def verify(row, root=ROOT):
    with patch.dict(sys.modules, {CARD_MODULE: sampling}):
        return admission.verified_card(row, root)

class AdmissionTests(unittest.TestCase):
    def test_four_configurations_keep_original_identity_distinct(self):
        points = [verify(fixture(b)) for b in admission.REQUIRED_BUDGETS]
        self.assertTrue(all(points))
        self.assertEqual(len({p["model_signature"] for p in points}), 4)
        self.assertEqual({p["source_model_signature"] for p in points}, {"original-model"})
        self.assertEqual({p["reasoning_budget"] for p in points}, set(admission.REQUIRED_BUDGETS))

    def test_native_qwen4_three_card_configurations_keep_distinct_source_identity(self):
        points = []
        for mode in ("low", "high", "xhigh"):
            row = fixture(None, "qwen4-35b-a3b-native-static2-" + mode)
            points.append(verify({**row, "model_signature": "native-" + mode,
                                  "run_id": "run-native-" + mode}))
        self.assertTrue(all(points))
        self.assertEqual(len({p["model_signature"] for p in points}), 3)
        self.assertEqual({p["source_model_signature"] for p in points},
                         {"native-low", "native-high", "native-xhigh"})
        self.assertTrue(all(p["reasoning_budget"] is None for p in points))

    def test_reject_legacy_forged_card_and_runtime(self):
        row = fixture()
        self.assertIsNone(verify({**row, "sampling_json": "{}"}))
        self.assertIsNone(verify({**row, "configuration_id": "made-up"}))
        self.assertIsNone(verify({**row, "runtime_json": '{"ctx_size":4096}'}))
        inference = json.loads(row["inference_json"])
        self.assertIsNone(verify({**row, "inference_json": json.dumps({**inference, "max_output_tokens": 4096})}))

    def test_every_reviewed_alias_is_eligible_for_standard_sampling(self):
        for key in sampling.load_card_profiles(ROOT):
            with self.subTest(model=key):
                row = fixture(None, key)
                identity = verify(row)
                self.assertIsNotNone(identity)
                self.assertIsNone(identity["reasoning_budget"])
                self.assertEqual(identity["source_run_id"], row["run_id"])
                self.assertEqual(identity["source_model_signature"], row["model_signature"])
        loyal = fixture(None, "loyal-6gb")
        self.assertIsNone(verify({**loyal, "model_key": "unknown-alias"}))
        self.assertIsNotNone(verify(fixture(64, "loyal-6gb-thinking")))

    def test_reject_rehashed_nonreviewed_sampling_and_nonbudget_overrides(self):
        row = fixture(None, "loyal-6gb")
        metadata = json.loads(row["sampling_json"])
        inference = json.loads(row["inference_json"])
        metadata["model_card_profile"]["settings"]["temperature"] = 0.1
        inference["temperature"] = 0.1
        forged = {**row, "sampling_json": json.dumps(metadata), "inference_json": json.dumps(inference),
                  "configuration_id": sampling.card_configuration_id(inference, metadata)}
        self.assertIsNone(verify(forged))
        metadata = json.loads(row["sampling_json"])
        inference = json.loads(row["inference_json"])
        for override in ({"max_output_tokens": 4096}, {"reasoning_budget": 64}, {"top_p": .1}):
            changed = {**inference, **override}
            self.assertIsNone(verify({**row, "inference_json": json.dumps(changed),
                                      "configuration_id": sampling.card_configuration_id(changed, metadata)}))
        self.assertIsNone(verify({**row, "experiment_kind": "recovery"}))
        self.assertIsNone(verify({**row, "experiment_kind": "sensitivity", "sweep_id": "generation-sensitivity"}))

    def test_archived_review_retains_published_identity(self):
        row = fixture(None, "loyal-6gb")
        data = json.loads((ROOT / "model-card-sampling.json").read_text())
        profile = next(p for p in data["profiles"] if "loyal-6gb" in p["model_keys"])
        import copy
        data["historical_profiles"] = [copy.deepcopy(profile)]
        profile["settings"]["temperature"] = 0.7
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path / "model-card-sampling.json").write_text(json.dumps(data))
            self.assertEqual(verify(row, path), verify(row))
            # New runs still use only the current revision.
            self.assertEqual(sampling.resolve_card_sampling(path, ("loyal-6gb",))[0]["temperature"], .7)
            data.pop("historical_profiles")
            (path / "model-card-sampling.json").write_text(json.dumps(data))
            self.assertIsNone(verify(row, path))

    def test_guard_requires_complete_advanced_not_core_or_archive_only(self):
        row = {**verify(fixture(None, "loyal-6gb")), "model_key": "loyal-6gb",
               "quality_coverage_complete": True, "quality_coverage_capabilities": 5,
               "observed_case_count": 300, "latency_p50_ms": 100}
        scope = {"decision": {"model_summaries": [row]}, "frontier": {"points": [row]}}
        bundle = {"overview": {"comparison_scopes": {"advanced": scope}},
                  "runs": {row["source_run_id"]: {"run": {"status": "COMPLETED"}}}}
        self.assertTrue(admission.model_card_coverage(bundle, ["loyal-6gb"])["coverage_ok"])
        self.assertFalse(admission.model_card_coverage(bundle, ["loyal-6gb-thinking"])["coverage_ok"])
        self.assertEqual(admission.missing_historical_configurations(bundle, {}), [row["model_signature"]])
        self.assertFalse(admission.model_card_coverage({}, ["loyal-6gb"])["coverage_ok"])
        scope["frontier"] = {"points": []}
        self.assertFalse(admission.model_card_coverage(bundle, ["loyal-6gb"])["coverage_ok"])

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

    def test_gemma_three_budget_campaign_requires_every_exact_point(self):
        key = "gemma-4-26b-a4b-qat-q4_0-thinking"
        budgets = (64, 128, 256)
        points = [{**verify(fixture(b, key)), "model_key": key,
                   "quality_coverage_complete": True, "quality_coverage_capabilities": 5,
                   "observed_case_count": 300, "latency_p50_ms": b} for b in budgets]
        self.assertEqual(len({p["model_signature"] for p in points}), 3)
        scope = {"decision": {"model_summaries": points}, "frontier": {"points": points}}
        bundle = {"overview": {"comparison_scopes": {"advanced": scope}},
                  "runs": {p["source_run_id"]: {"run": {"status": "COMPLETED"}} for p in points}}
        self.assertTrue(admission.campaign_coverage(bundle, "final", model_key=key, budgets=budgets)["coverage_ok"])
        self.assertFalse(admission.campaign_coverage(bundle, "final")["coverage_ok"])
        scope["frontier"] = {"points": points[:-1]}
        self.assertFalse(admission.campaign_coverage(bundle, "final", model_key=key, budgets=budgets)["coverage_ok"])

if __name__ == "__main__":
    unittest.main()
