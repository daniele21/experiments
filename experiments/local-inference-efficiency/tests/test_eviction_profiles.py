import unittest
from types import SimpleNamespace
import guarded_loader as g

class EvictionProfileTests(unittest.TestCase):
    def test_fixed_profiles_same_budget(self):
        baseline=g.profile_config("pipeline-2w")
        for p,mode in (("pipeline-age-2w","age"),("pipeline-decay-2w","decay")):
            config=g.profile_config(p)
            self.assertEqual(config.pop("eviction_policy"),mode)
            self.assertEqual(config,{k:v for k,v in baseline.items() if k!="eviction_policy"})

    def test_cannot_use_nonstandard_graph_or_load_only(self):
        for fields in ({"command":"guarded-load"},{"command":"guarded-prefill","prompt_tokens":32},
                       {"command":"guarded-infer","prefill_strategy":"chunked"}):
            with self.assertRaises(g.Refusal):
                g.run(SimpleNamespace(profile="pipeline-age-2w",**fields))
