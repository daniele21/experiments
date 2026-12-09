import unittest
from adaptive_prefill_plan import candidates,select

class AdaptivePrefillTests(unittest.TestCase):
    def test_narrowest_bank_requires_three_waves(self):
        b=[{"bank":0,"experts":256,"slots":256},{"bank":1,"experts":256,"slots":108}]
        out=select(b,8,32)
        self.assertEqual(out["chosen"]["profile"],"prefill-compact-3w")
        self.assertEqual([x["ubatch"] for x in out["candidates"]],[13,27,32])
        self.assertFalse(out["native_inference_authorized"])

    def test_no_extrapolation_past_native_ceiling(self):
        out=select([{"bank":0,"experts":256,"slots":256}],8,256)
        self.assertEqual(out["chosen"]["ubatch"],32)
        self.assertEqual(out["chosen"]["waves"],1)
        self.assertFalse(out["chosen"]["requested_ubatch_covered"])

    def test_cannot_fit_one_token(self):
        self.assertEqual(candidates([{"bank":0,"experts":256,"slots":7}],8),[])

    def test_requires_matched_quality_and_three_repeats(self):
        banks=[{"bank":0,"experts":256,"slots":256}]
        ms={p:{"ubatch":32,"quality_pass":True,"identity_match":True,"swap_growth_bytes":0,
                "repetitions":3,"prefill_tps":n} for p,n in
                [("prefill-adaptive",10),("prefill-compact",20),("prefill-compact-3w",30)]}
        self.assertEqual(select(banks,8,32,ms)["chosen"]["waves"],3)
        ms["prefill-compact-3w"]["repetitions"]=1
        self.assertEqual(select(banks,8,32,ms)["chosen"]["waves"],1)
