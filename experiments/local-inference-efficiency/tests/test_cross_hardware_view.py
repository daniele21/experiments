import json
from pathlib import Path
import tempfile
import unittest

import cross_hardware_view as view
import cross_hardware as cross
from test_cross_hardware import rows, receipt


class CrossHardwareViewTest(unittest.TestCase):
    def test_sanitized_matched_pair(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            out = root / "results/cross-hardware"
            out.mkdir(parents=True)
            for arm in ("metal", "cuda-gb10"):
                result = cross.import_native(rows(arm), receipt(arm))
                result["private_path"] = "/private/secret"
                (out / (result["run_id"] + ".json")).write_text(json.dumps(result))
            result = view.reports(root)
            self.assertEqual(len(result["runs"]), 2)
            self.assertEqual(len(result["comparisons"]), 1)
            self.assertNotIn("/private/", str(result))

    def test_missing_data_never_becomes_zero(self):
        result = view.project({"schema": cross.SCHEMA, "run_id": "a" * 32,
                               "scope": "device_timeline", "status": "observed",
                               "host": {"system": "Linux"},
                               "timeline": [{"elapsed_s": 0, "reported_power_w": None,
                                             "private": "secret"}], "metrics": {}})
        self.assertIsNone(result["timeline"][0]["reported_power_w"])
        self.assertIsNone(result["metrics"]["sample_window_sensor_joules"])
        self.assertNotIn("secret", str(result))
