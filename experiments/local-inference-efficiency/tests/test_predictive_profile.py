import unittest
import guarded_loader as g

class PredictiveProfileTests(unittest.TestCase):
    def test_matched_profile(self):
        a,b=[g.profile_config(p) for p in ("pipeline-2w","pipeline-predictive-2w")]
        self.assertFalse(a.pop("predictive_lookahead"))
        self.assertTrue(b.pop("predictive_lookahead"))
        self.assertEqual(a,b)
    def test_accounting(self):
        line="korgis_qwen_cache_pread: logical_bytes = 100, staging_bytes = 64, read_ranges = 2, expert_slabs = 2, pipeline = 1, workers = 2, cumulative_read_us = 15, upload_us = 3, file_only = 1"
        ahead="\nkorgis_qwen_wave_lookahead: reserved_bytes = 16, jobs = 3, prefetched_bytes = 30, reused_bytes = 20, wait_us = 1\nLAB_PREDICTIVE_LOOKAHEAD failures=0"
        self.assertEqual(g.io_summary(line+ahead)["predictive_prefetch"]["wasted_bytes"],10)
        self.assertIsNone(g.io_summary(line+ahead.replace("reused_bytes = 20","reused_bytes = 31")))
