import unittest
from unittest.mock import patch
import optimize_campaign as campaign


class OptimizationCampaignTests(unittest.TestCase):
    def test_fixed_sequential_matrix(self):
        plan = campaign.matrix("all")
        self.assertEqual(len(plan), 20)
        self.assertEqual(plan[:2], [("smoke","pipeline-2w"),("smoke","pipeline-batched-2w")])
        self.assertEqual(plan.count(("document","pipeline-2w")), 3)
        self.assertEqual(plan.count(("document","pipeline-batched-2w")), 3)
        self.assertEqual(plan[-1], ("capacity","pipeline-2w-8g"))
        self.assertEqual(len(campaign.matrix("screen")), 8)
        self.assertEqual(len(campaign.matrix("upload-replicated")), 12)

    def test_upload_requires_counter_parity(self):
        with patch.object(campaign.comparison, "result", return_value=("observed","ok")):
            report = {"metrics":{"upload_chunks": 8,"upload_fences": 4}}
            self.assertEqual(campaign.upload_result(report,"pipeline-2w","smoke")[0],"excluded")
            self.assertEqual(campaign.upload_result(report,"pipeline-batched-2w","smoke")[0],"observed")

    def test_reviewed_source_requires_exact_full_tree(self):
        from types import SimpleNamespace
        args=SimpleNamespace(reviewed_source="a"*40,expected_source="b"*40,expected_tree="c"*40)
        with patch.object(campaign, "git", side_effect=["a"*40,"c"*40]):
            self.assertEqual(campaign.verify_checkout_identity(args),"a"*40)
        with patch.object(campaign, "git", side_effect=["a"*40,"d"*40]):
            with self.assertRaises(ValueError):
                campaign.verify_checkout_identity(args)

    def test_trace_requires_cleanup(self):
        self.assertEqual(campaign.trace_result({"cleanup_complete":False})[1],"cleanup_not_confirmed")

    def test_capacity_only_before_context_and_with_known_host(self):
        report={"status":"blocked","reason":"host_headroom","cleanup_complete":True,
                "inference_exercised":False,"phases":{},
                "timeline":[{"native_pressure":2,"runner_workers":1}]}
        self.assertTrue(campaign.recoverable_capacity(report))
        for change in ({"reason":"native_pressure_not_normal"},{"reason":"reclaim_paging_growth"},
                       {"cleanup_complete":False},{"inference_exercised":True},
                       {"phases":{"context_ready":True}},
                       {"timeline":[{"native_pressure":4,"runner_workers":1}]},
                       {"timeline":[{"native_pressure":2,"runner_workers":2}]},
                       {"timeline":[]}):
            self.assertFalse(campaign.recoverable_capacity(dict(report,**change)))

    def test_reclaim_comparison_rejected_outside_exclusive_fixed_profiles(self):
        from types import SimpleNamespace
        for changes in ({"profile":"official-lazy"},{"profile":"serial-1g"},
                        {"require_single_runner":False},{"guarded_streaming_artifact":False},
                        {"memory_policy":"reclaim-sweep"}):
            req=dict(command="guarded-infer",comparison="smoke",profile="pipeline-2w",
                     guarded_streaming_artifact=True,require_single_runner=True,
                     memory_policy="reclaim-aware")
            with self.assertRaisesRegex(campaign.guard.Refusal,"invalid_comparison_profile"):
                campaign.guard.run(SimpleNamespace(**(req|changes)))

    def test_supervisor_only_reuse_requires_native_and_recipe(self):
        from types import SimpleNamespace
        args=SimpleNamespace(reviewed_source="a"*40,expected_source="b"*40,
            expected_tree="c"*40,reviewed_tree="d"*40,artifact_native_tree="e"*40,
            artifact_recipe_blob="f"*40)
        with patch.object(campaign,"git",side_effect=["a"*40,"d"*40,"e"*40,"f"*40]):
            self.assertEqual(campaign.verify_checkout_identity(args),"a"*40)
        with patch.object(campaign,"git",side_effect=["a"*40,"d"*40,"e"*40,"0"*40]):
            with self.assertRaisesRegex(ValueError,"native equivalence"):
                campaign.verify_checkout_identity(args)
