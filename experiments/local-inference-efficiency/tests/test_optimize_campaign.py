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
