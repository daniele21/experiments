import unittest
from unittest.mock import patch
from argparse import Namespace
import lab

class LabTests(unittest.TestCase):
    def test_endpoint(self):
        self.assertEqual(lab.endpoint("http://127.0.0.1:1235"),("127.0.0.1",1235))
        for value in ("https://127.0.0.1:1235","http://example.org:1235","http://127.0.0.1:1235/v1"):
            with self.assertRaises(ValueError):
                lab.endpoint(value)

    def test_plan_unique(self):
        ids=[v["id"] for v in lab.campaign()["variants"]]
        self.assertEqual(len(ids),len(set(ids)))

    @patch("lab.request")
    @patch("lab.memory",return_value={"native_pressure":2,"swap_bytes":0})
    def test_guard(self, memory, request):
        args=Namespace(endpoint="http://127.0.0.1:1235",variant="korgis-managed",
                       model="qwen4",confirm_existing_runtime=True)
        report=lab.run_smoke(args)
        self.assertEqual(report["status"],"blocked")
        request.assert_not_called()

    @patch("lab.memory",return_value={"native_pressure":1,"swap_bytes":0})
    @patch("lab.request",side_effect=[{"data":[{"id":"qwen4"}]},
                                     {"choices":[{}],"usage":{"completion_tokens":64}}])
    def test_missing_native_metrics(self, request, memory):
        args=Namespace(endpoint="http://127.0.0.1:1235",variant="korgis-managed",
                       model="qwen4",confirm_existing_runtime=True)
        report=lab.run_smoke(args)
        self.assertEqual(report["status"],"observed")
        self.assertIsNone(report["metrics"]["decode_tps"])
        self.assertFalse(report["comparable"])
        self.assertEqual(report["metrics"]["swap_delta_bytes"],0)

if __name__=="__main__":
    unittest.main()
