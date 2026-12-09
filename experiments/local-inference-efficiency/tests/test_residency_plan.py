import unittest
from residency_plan import plan,GIB,MIB

def samples(pressure=1,available=10*GIB,workers=0):
    return [{"timestamp":t,"native_pressure":pressure,"runner_workers":workers,
             "available_estimate_bytes":available,"compressor_bytes":GIB,
             "swap_bytes":0,"pageouts_bytes":0,"swapouts_bytes":0} for t in (95,97,99)]

def measurement(n,p,d,identity="same"):
    return {"cache_gib":n,"identity":identity,"quality_pass":True,"cleanup_complete":True,
            "swap_growth_bytes":0,"repetitions":3,"prefill_tps":p,"decode_tps":d}

class ResidencyTests(unittest.TestCase):
    def run_plan(self,ss=None,mm=None,**kwargs):
        config=dict(current_gib=1,now=100,last_change=0,identity="same",context_idle=True)
        config.update(kwargs)
        return plan(samples() if ss is None else ss,[measurement(1,10,8),measurement(2,12,9)] if mm is None else mm,**config)

    def test_hysteresis_and_replicated_step(self):
        self.assertEqual(self.run_plan()["reason"],"hysteresis")
        ss=samples()
        for row in ss:row["timestamp"]+=100
        out=self.run_plan(ss,now=200)
        self.assertEqual((out["action"],out["target_cache_gib"]),("recreate_higher",2))
        self.assertFalse(out["allocation_authorized"])
        self.assertFalse(out["live_resize_supported"])

    def test_active_context_never_resizes(self):
        self.assertEqual(self.run_plan(context_idle=False)["reason"],"active_context_no_live_resize")
        self.assertEqual(self.run_plan(samples(pressure=4),context_idle=False)["action"],"stop")

    def test_warning_and_paging(self):
        self.assertEqual(self.run_plan(samples(pressure=2))["reason"],"warning_no_growth")
        ss=samples()
        ss[-1]["swapouts_bytes"]=32*MIB
        out=self.run_plan(ss,current_gib=4)
        self.assertEqual((out["action"],out["target_cache_gib"]),("recreate_lower",2))

    def test_no_unsafe_upsize_on_bad_evidence(self):
        ss=samples()
        for row in ss:row["timestamp"]+=100
        self.assertEqual(self.run_plan(ss,[measurement(1,10,8),measurement(2,12,9,"other")],now=200)["action"],"hold")
        self.assertEqual(self.run_plan(ss,[measurement(1,10,8),measurement(2,20,6)],now=200)["action"],"hold")
        self.assertEqual(self.run_plan(samples(workers=2))["reason"],"host_not_exclusive")
