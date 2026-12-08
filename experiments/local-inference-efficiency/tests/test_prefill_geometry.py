import unittest

from prefill_geometry import assess


class PrefillGeometryTests(unittest.TestCase):
    def test_observed_bank(self):
        row = assess(256, 8, 108, 32, 2)
        self.assertEqual(row["required_waves"], 3)
        self.assertEqual(row["conservative_ubatch"], 27)
        self.assertFalse(row["geometry_feasible"])

    def test_all_experts_fit_in_waves(self):
        row = assess(256, 8, 108, 256, 3)
        self.assertTrue(row["geometry_feasible"])
        self.assertEqual(row["conservative_ubatch"], 256)
        self.assertEqual(row["sparse_route_entries"], 2048)

    def test_single_wave(self):
        row = assess(256, 8, 108, 8, 1)
        self.assertEqual(row["required_waves"], 1)

    def test_invalid(self):
        for args in ((0,8,108,32,2),(4,8,108,32,2),(256,8,0,32,2),(256,8,108,True,2)):
            with self.assertRaises(ValueError):
                assess(*args)
