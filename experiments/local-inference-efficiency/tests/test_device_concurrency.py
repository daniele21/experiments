import unittest

import concurrency_probe as concurrency
import device_timeline as telemetry


class DeviceTimelineTest(unittest.TestCase):
    def test_energy_integration_uses_adjacent_valid_samples_only(self):
        rows = [{"elapsed_s": t, "device": "nvidia-gb10", "reported_power_w": p,
                 "host_available_bytes": 100 - t}
                for t, p in [(0, 10), (1, 20), (2, None), (3, 30), (4, 40)]]
        summary = telemetry.summarize(rows, 1, completed=True)
        self.assertEqual(summary["observed_interval_sensor_joules"], 50)
        self.assertEqual(summary["power_coverage_fraction"], 0.5)
        self.assertIsNone(summary["sample_window_sensor_joules"])
        self.assertEqual(summary["sampled_min_host_available_bytes"], 96)
        self.assertIsNone(summary["peak_unified_memory_bytes"])

    def test_missing_and_long_gap_never_invent_energy(self):
        rows = [{"elapsed_s": t, "device": "nvidia-gb10", "reported_power_w": 20}
                for t in (0, 10)]
        self.assertIsNone(telemetry.summarize(rows, 1, completed=True)["observed_interval_sensor_joules"])
        self.assertIsNone(telemetry.summarize([], 1, completed=True)["joules_per_token"])

    def test_complete_window_and_interrupted_window(self):
        rows = [{"elapsed_s": t, "device": "nvidia-gb10", "reported_power_w": 20}
                for t in (0, 1, 2)]
        self.assertEqual(telemetry.summarize(rows, 1, completed=True)["sample_window_sensor_joules"], 40)
        self.assertIsNone(telemetry.summarize(rows, 1, completed=False)["sample_window_sensor_joules"])


    def test_energy_requires_complete_bracketing(self):
        rows = [{"elapsed_s": t, "device": "nvidia-gb10", "reported_power_w": 20}
                for t in (0, 1, 2, 3)]
        self.assertAlmostEqual(telemetry.workload_sensor_energy(rows, 0.5, 2.5, 1), 40)
        self.assertIsNone(telemetry.workload_sensor_energy(rows, 0.5, 3.5, 1))
        rows[1]["reported_power_w"] = None
        self.assertIsNone(telemetry.workload_sensor_energy(rows, 0.5, 2.5, 1))

    def test_invalid_sensor_values(self):
        for x in ("N/A", "nan", "inf", "-1", "101"):
            self.assertIsNone(telemetry.value(x, 100))
        self.assertEqual(telemetry.value("0", 100), 0)


class ConcurrencyTest(unittest.TestCase):
    def test_aggregate_uses_wave_wall_time_and_real_usage(self):
        results = [{"status": "observed", "metrics": {"completion_tokens": n,
                    "first_content_s": t, "elapsed_s": e}}
                   for n, t, e in [(20, 1, 4), (30, 2, 5)]]
        report = concurrency.aggregate(results, 5)
        self.assertEqual(report["aggregate_completion_tokens_per_second"], 10)
        self.assertEqual(report["median_first_content_s"], 1.5)
        self.assertIsNone(report["native_decode_tps"])
        results[1]["metrics"]["completion_tokens"] = None
        self.assertIsNone(concurrency.aggregate(results, 5)["aggregate_completion_tokens_per_second"])

    def test_partial_wave_does_not_claim_aggregate_token_rate(self):
        results = [{"status": "observed", "metrics": {"completion_tokens": 20,
                    "first_content_s": 1, "elapsed_s": 4}}, {"status": "failed", "metrics": {}}]
        report = concurrency.aggregate(results, 5)
        self.assertEqual(report["failed_requests"], 1)
        self.assertIsNone(report["aggregate_completion_tokens_per_second"])

    def test_requires_manual_stage_review(self):
        with self.assertRaisesRegex(ValueError, "lower-concurrency"):
            concurrency.run("http://127.0.0.1:8000", "test", "vLLM", "cuda-gb10", 2, True, False)
