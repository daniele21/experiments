import unittest

import comparison
import guarded_loader as guard


class ComparisonTests(unittest.TestCase):
    def test_native_cap_and_failed_cleanup_are_distinct(self):
        report = {"cleanup_complete": True, "status": "blocked",
                  "reason": "native_allocation_cap", "inference_exercised": False}
        self.assertEqual(comparison.result(report, "official-lazy", "smoke"),
                         ("refused", "native_allocation_cap"))
        report["cleanup_complete"] = False
        self.assertEqual(comparison.result(report, "official-lazy", "smoke"),
                         ("stop", "cleanup_not_confirmed"))

    def test_successful_decode_with_swap_does_not_rank(self):
        report = {"cleanup_complete": True, "status": "observed", "identity_verified": True,
                  "generation": {"complete": True, "quality_pass": True},
                  "metrics": dict.fromkeys(comparison.TIMINGS, 1) |
                             {"peak_swap_growth_bytes": 1, "swap_delta_bytes": 0}}
        self.assertEqual(comparison.result(report, "serial-1g", "document"), ("excluded", "new_swap"))
        report["metrics"]["peak_swap_growth_bytes"] = 0
        report["generation"]["quality_pass"] = False
        self.assertEqual(comparison.result(report, "serial-1g", "document"),
                         ("excluded", "document_answer_failed"))

    def test_three_successes_and_full_metrics_required_for_median(self):
        trials = [{"profile": "official-lazy", "workload": "document", "outcome": "observed",
                   "metrics": dict.fromkeys(comparison.TIMINGS, timing)} for timing in (1, 3, 5)]
        self.assertEqual(comparison.summarize(trials[:2]), [])
        self.assertEqual(comparison.summarize(trials)[0]["median"]["ttft_s"], 3)
        trials[1]["outcome"] = "excluded"
        self.assertEqual(comparison.summarize(trials), [])

    def test_batched_replicates_use_same_summary_contract(self):
        rows = [{"profile": p, "workload": "document", "outcome": "observed",
                 "metrics": dict.fromkeys(comparison.TIMINGS, 1)}
                for p in comparison.BATCHED_PROFILES for _ in range(3)]
        self.assertEqual(len(comparison.summarize(rows, comparison.BATCHED_PROFILES)), 2)
        self.assertEqual(len(comparison.BATCHED_ORDERS), 3)

    def test_comparison_rejects_reclaim_and_larger_cache_before_preflight(self):
        for profile, policy in (("official-lazy", "reclaim-aware"), ("serial-2g", "strict")):
            args = type("Args", (), {"comparison": "smoke", "command": "guarded-infer",
                                     "profile": profile, "memory_policy": policy})()
            with self.assertRaisesRegex(guard.Refusal, "invalid_comparison_profile"):
                guard.run(args)

    def test_native_cap_report_keeps_the_requested_bytes(self):
        class Channel:
            def send(self, command):
                self.command = command

            def receive(self):
                return {"event": "native_refusal", "reason": "allocation_cap", "bytes": 6 * 1024**3}

        report = {}
        with self.assertRaisesRegex(guard.Refusal, "native_allocation_cap"):
            guard.protocol(Channel(), report, None, None, lambda: None)
        self.assertEqual(report["native_refusal"]["requested_bytes"], 6 * 1024**3)

    def test_comparison_settles_before_first_allocation_grant(self):
        order = []

        class Channel:
            def send(self, command):
                order.append(command)

            def receive(self):
                return {"event": "request", "id": 1, "kind": "buffer", "bytes": guard.MIB}

        def refuse_unsettled(*, pending):
            order.append(pending)
            raise guard.Refusal("memory_not_settled")

        with self.assertRaisesRegex(guard.Refusal, "memory_not_settled"):
            guard.protocol(Channel(), {}, None, None, refuse_unsettled, generate=True, comparison="smoke")
        self.assertEqual(order, ["begin", guard.MIB + guard.PADDING])
