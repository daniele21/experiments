import tempfile
from pathlib import Path
import unittest
from native_trace import summarize_public_trace
from test_native_trace import fixture

class NativeGeometryAggregateTests(unittest.TestCase):
    def test_exact_capacity_replay_is_aggregate_only(self):
        geometry=[{"bank":i,"layer_count":1,"experts":8,"slots":4,"planned_bytes":1024} for i in range(2)]
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/"public.mct";path.write_bytes(fixture())
            out=summarize_public_trace(path,geometry,{"cache_hits":0,"cache_misses":5,"cpu_misses":0})
        self.assertTrue(out["actual_slots_verified"])
        self.assertEqual(len(out["results"]),16)
        self.assertEqual(len(out["actual_geometry_replay"]["results"]),3)
        self.assertFalse(out["native_parity_verified"])
        self.assertIn("aggregate_match",out["actual_geometry_replay"]["baseline_counter_check"])
