import unittest
import guarded_loader as g

class DirectBankTests(unittest.TestCase):
    def test_matched_serial_geometry(self):
        a,b=[g.profile_config(p) for p in ("serial-1g","serial-direct-1g")]
        self.assertFalse(a.pop("direct_bank_read"))
        self.assertTrue(b.pop("direct_bank_read"))
        self.assertEqual(a,b)
    def test_requires_exact_direct_accounting(self):
        line="korgis_qwen_cache_pread: logical_bytes = 100, staging_bytes = 64, read_ranges = 2, expert_slabs = 2, pipeline = 0, workers = 0, cumulative_read_us = 15, upload_us = 3, file_only = 1"
        self.assertEqual(g.io_summary(line+"\nLAB_DIRECT_BANK bytes=100 reads=2")["direct_bank_bytes"],100)
        self.assertIsNone(g.io_summary(line+"\nLAB_DIRECT_BANK bytes=99 reads=2"))
        self.assertIsNone(g.io_summary(line+"\nLAB_DIRECT_BANK bytes=100 reads=1"))
