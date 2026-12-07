import unittest
from types import SimpleNamespace
import sweep
import guarded_loader as g
import verify_inputs as vi

class SweepTests(unittest.TestCase):
    def setUp(self):
        self.args=SimpleNamespace(expected_source="a"*40,expected_tree="b"*40,expected_binary_sha256="c"*64)
    def report(self,profile="pipeline-2w",workload="generation"):
        cfg=g.profile_config(profile);cfg["actual_ubatch"]=cfg["ubatch"]
        ids=[198,7090,14791,18675,310,19820,10903,5757,321,3983,421,513,25241,321,1542,383,2136,7370,466,13343,11,4598,1056,37281,383,8434,9158,15814,13,1061,3254,421,795,8427,11,1558,4706,11,321,42903,11822,5774,383,279,1156,579,11436,11,1680,430,4204,17943,11,33863,11,466,2136,15814,13,198,1536,81088,314,8509]
        gen={"prompt_tokens":10,"complete":True,"stop":"limit","tokens":[{"token_id":i} for i in ids]} if workload=="generation" else {"prompt_tokens":32,"complete":True,"stop":"prefill_only","tokens":[],"sampled_token_id":2695}
        return {"status":"observed","cleanup_complete":True,"identity_verified":True,"variant":profile,
                "scope":"guarded_inference" if workload=="generation" else "guarded_prefill_probe",
                "prefill_strategy":"native","memory_policy":"reclaim-sweep","inference_exercised":True,
                "comparable":False,"serving_authorized":False,"phases":{"released":{"event":"released"}},
                "native_exit":{"before_cleanup":0},"identity":{"model_manifest_sha256":vi.MANIFEST,
                "binary_sha256":self.args.expected_binary_sha256,"source":self.args.expected_source,"tree":self.args.expected_tree},
                "effective_config":cfg,"generation":gen,"metrics":{"prefill_tps":6.0,"decode_tps":7.0},
                "native_diagnostics":{"cache_io":{"workers":cfg["io_workers"],"pipeline":int(cfg["io_pipeline"]),
                    "file_only":1,"logical_bytes":100,"cache_hits":10,"cache_misses":4}}}
    def test_plan_and_exact_outputs(self):
        self.assertEqual(len(sweep.plan()["generation_profiles"]),6)
        for profile,workload in (("pipeline-2w","generation"),("prefill-lookahead","prefill")):
            r=self.report(profile,workload)
            self.assertEqual(sweep.qualify(r,profile,workload,self.args),("qualified","exact_reference_match"))
        r=self.report();r["generation"]["tokens"][0]["token_id"]=0
        self.assertEqual(sweep.qualify(r,"pipeline-2w","generation",self.args)[0],"regression")
        r["generation"]["tokens"][0]["token_id"]=None
        self.assertEqual(sweep.qualify(r,"pipeline-2w","generation",self.args)[0],"fatal")
    def test_capacity_refusal_does_not_hide_unsafe_failure(self):
        r={"status":"blocked","reason":"host_headroom","cleanup_complete":True,"inference_exercised":False}
        self.assertEqual(sweep.qualify(r,"serial-2g","generation",self.args)[0],"refused")
        for change in ({"cleanup_complete":False},{"reason":"reclaim_paging_growth"},{"reason":"native_pressure_not_normal"},{"inference_exercised":True}):
            self.assertEqual(sweep.qualify(dict(r,**change),"serial-2g","generation",self.args)[0],"fatal")
    def test_replicated_medians_only_for_three_qualified(self):
        rows=[{"profile":"a","workload":"generation","qualification":"qualified","metrics":{"decode_tps":v,"prefill_tps":2}} for v in (1,9,3)]
        self.assertEqual(sweep.medians(rows,["a"])[0]["median_decode_tps"],3)
        rows[0]["qualification"]="refused"
        self.assertEqual(sweep.medians(rows,["a"]),[])

    def test_bundle_verified_once_and_mutation_refused(self):
        from tempfile import TemporaryDirectory
        from pathlib import Path
        from unittest.mock import patch
        with TemporaryDirectory() as td:
            first=Path(td)/vi.SHARD_NAMES[0]
            for name in vi.SHARD_NAMES:(Path(td)/name).write_bytes(b"fixture")
            session=vi.BundleSession()
            with patch.object(vi,"verify_bundle") as verify:
                self.assertEqual(session.verify(first)[1],"full_rehash")
                self.assertEqual(session.verify(first)[1],"campaign_verified_unchanged")
                verify.assert_called_once_with(first)
                (Path(td)/vi.SHARD_NAMES[1]).write_bytes(b"changed longer")
                with self.assertRaises(ValueError):session.verify(first)
                verify.assert_called_once_with(first)
