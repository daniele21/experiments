import unittest
from io import BytesIO
from native_trace import read_trace
from test_native_trace import fixture
from native_policy_replay import compare

class NativePolicyReplayTests(unittest.TestCase):
    def test_geometry_and_payload(self):
        banks,rows=read_trace(BytesIO(fixture()),include_tokens=True)
        telemetry=[{"bank":b["bank"],"layer_count":len(b["layers"]),"experts":b["experts"],"slots":4,"planned_bytes":1024} for b in banks]
        result=compare(rows,banks,telemetry)
        self.assertTrue(result["actual_slots_verified"])
        self.assertEqual(len(result["results"]),3)
        self.assertEqual(result["results"][0]["logical_miss_payload_bytes"],240)
        telemetry[0]["experts"]=9
        with self.assertRaises(ValueError):compare(rows,banks,telemetry)
