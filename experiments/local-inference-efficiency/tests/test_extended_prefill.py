import unittest
from types import SimpleNamespace
import guarded_loader as g

class ExtendedPrefillTests(unittest.TestCase):
    def test_exact_profiles_and_caps(self):
        a,b=[g.profile_config(p) for p in g.EXTENDED_PREFILL_PROFILES]
        self.assertEqual((a["batch"],b["batch"]),(64,64))
        self.assertEqual((a["ubatch"],b["ubatch"]),(8,64))
        self.assertEqual(b["compact_wave_limit"],3)
        self.assertEqual((a["single_cap_bytes"],a["payload_cap_bytes"]),(b["single_cap_bytes"],b["payload_cap_bytes"]))
        self.assertEqual(g.profile_config("prefill-compact-3w")["ubatch"],32)

    def test_requires_matching_extended_profile(self):
        for profile,tokens,policy in (("pipeline-2w",64,"reclaim-sweep"),
                                      ("prefill-compact-3w-64",32,"reclaim-sweep"),
                                      ("prefill-baseline-64",64,"strict")):
            with self.assertRaisesRegex(g.Refusal,"invalid_extended_prefill_profile"):
                g.run(SimpleNamespace(command="guarded-prefill",profile=profile,prompt_tokens=tokens,memory_policy=policy))
