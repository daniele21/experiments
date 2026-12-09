import unittest

from class_lru_replay import replay_class_lru


def row(layer, experts, tokens=1, bank=0):
    return {"bank": bank, "layer": layer, "experts": experts, "tokens": tokens}


class ClassLRUReplayTests(unittest.TestCase):
    def test_batch_hits_are_protected(self):
        rows = [row(0, [0, 1]), row(0, [2, 0])]
        result = replay_class_lru(rows, 2)
        self.assertEqual((result["hits"], result["misses"], result["evictions"]), (1, 3, 1))

    def test_frequent_expert_retained(self):
        rows = [row(0, [0]), row(0, [0]), row(0, [0]), row(0, [1]),
                row(0, [2]), row(0, [0])]
        result = replay_class_lru(rows, 2)
        self.assertEqual((result["hits"], result["misses"]), (3, 3))
        self.assertFalse(result["native_parity_verified"])

    def test_distinct_banks_and_layers(self):
        result = replay_class_lru([row(0,[0]), row(1,[0],bank=1), row(0,[0])], 1)
        self.assertEqual(result["hits"], 1)
        self.assertEqual(replay_class_lru([row(0,[0,1])],1)["status"], "infeasible")

    def test_per_bank_caps_and_modes(self):
        rows=[row(0,[0,1]),row(1,[0],bank=1),row(0,[2,0]),row(1,[0],bank=1)]
        for mode in ("class-lru","age","decay"):
            result=replay_class_lru(rows,{0:2,1:1},mode)
            self.assertEqual((result["hits"],result["misses"]),(2,4))
            self.assertEqual(result["banks"]["1"],{"hits":1,"misses":1,"evictions":0})
            self.assertEqual(result["victim_mode"],mode)
            self.assertFalse(result["native_parity_verified"])
        with self.assertRaises(ValueError):replay_class_lru(rows,{0:2})

    def test_age_candidate_can_differ_from_frequency(self):
        rows=[row(0,[0]) for _ in range(10)]+[row(0,[1],tokens=2),row(0,[2]),row(0,[0])]
        self.assertGreater(replay_class_lru(rows,2,"class-lru")["hits"],replay_class_lru(rows,2,"age")["hits"])
