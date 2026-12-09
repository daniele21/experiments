import unittest
from unittest.mock import patch
from types import SimpleNamespace
import autotune as a
import local_autotune as l
import guarded_loader as g
from test_sweep import SweepTests

class AutotuneTests(unittest.TestCase):
    def row(self,p,d=8,pre=10,outcome="qualified"):
        return {"profile":p,"outcome":outcome,"metrics":{"decode_tps":d,"prefill_tps":pre,"allocated_bytes":100}}

    def test_select_and_replicate(self):
        c="pipeline-batched-2w"
        screen=[self.row(a.BASELINE),self.row(c,10),self.row("serial-1g",11,pre=7)]
        self.assertEqual(a.screening_winner(screen,"decode_tps"),c)
        rows=[self.row(p,10 if p==c else 8) for pair in a.pair_order(c) for p in pair]
        self.assertEqual(a.decide(rows,c,"decode_tps")["recommended_profile"],c)
        self.assertFalse(a.decide(rows,c,"decode_tps")["allocation_authorized"])
        rows[-1]["metrics"]["prefill_tps"]=5
        rows[1]["metrics"]["prefill_tps"]=5
        self.assertEqual(a.decide(rows,c,"decode_tps")["recommended_profile"],a.BASELINE)
        self.assertIsNone(a.decide(rows[:-1],c,"decode_tps")["recommended_profile"])

    def test_exact_report_required(self):
        fixture=SweepTests();fixture.setUp()
        r=fixture.report()
        boundary={"runner_workers":0,"native_pressure":1}
        r.update(timeline=[boundary],memory_before=boundary,memory_after=boundary)
        r["metrics"].update(peak_swap_growth_bytes=0,swap_delta_bytes=0,allocated_bytes=1024,ttft_s=1,
            timing_scope="synchronized_native_compute_including_inline_guard_waits")
        self.assertEqual(a.qualify(r,a.BASELINE,vars(fixture.args))[0],"qualified")
        r["metrics"]["peak_swap_growth_bytes"]=1
        self.assertEqual(a.qualify(r,a.BASELINE,vars(fixture.args))[0],"excluded")
        r["metrics"]["peak_swap_growth_bytes"]=0
        r["timeline"]=[{"runner_workers":1,"native_pressure":1}]
        self.assertEqual(a.qualify(r,a.BASELINE,vars(fixture.args))[0],"fatal")

    def test_scope_and_safe_recovery(self):
        base=dict(command="guarded-infer",local_campaign=True,profile="pipeline-2w",memory_policy="reclaim-sweep")
        with patch.dict("os.environ",{"GITHUB_ACTIONS":"true"}):
            with self.assertRaisesRegex(g.Refusal,"invalid_local_campaign_scope"):g.run(SimpleNamespace(**base))
        for extra in ({"require_single_runner":True},{"memory_policy":"strict"},{"command":"guarded-prefill"}):
            with self.assertRaisesRegex(g.Refusal,"invalid_local_campaign_scope"):g.run(SimpleNamespace(**(base|extra)))
        r={"reason":"host_headroom","cleanup_complete":True,"timeline":[{"runner_workers":0,"native_pressure":2}]}
        self.assertTrue(l.recoverable(r))
        self.assertFalse(l.recoverable(r|{"timeline":[{"runner_workers":1,"native_pressure":1}]}))
        self.assertFalse(l.recoverable(r|{"phases":{"context_ready":True}}))
