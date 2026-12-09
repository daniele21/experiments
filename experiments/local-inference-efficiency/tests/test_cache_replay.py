import json
from pathlib import Path
import tempfile
import unittest

from cache_replay import load_trace, replay


class CacheReplayTests(unittest.TestCase):
    def trace(self, rows):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "trace.jsonl"
            path.write_text("\n".join(json.dumps(row) for row in rows))
            return load_trace(path)

    def test_duplicates_and_layer_identity(self):
        rows = self.trace([{"bank": 0, "layer": layer, "experts": [1, 1, 2]}
                           for layer in (0, 0, 1)])
        result = replay(rows, 2, "lru")
        self.assertEqual((result["hits"], result["misses"]), (2, 4))
        self.assertEqual(result["evictions"], 2)

    def test_atomic_batch_protects_resident_hits(self):
        batches = [(0, ((0, 1), (0, 2))), (0, ((0, 3), (0, 1)))]
        for policy in ("lru", "lfu", "belady"):
            result = replay(batches, 2, policy)
            self.assertEqual((result["hits"], result["misses"]), (1, 3))

    def test_separate_banks_and_refusal(self):
        batches = [(0, ((0, 1),)), (1, ((0, 1),)), (0, ((0, 1),))]
        self.assertEqual(replay(batches, 1, "lru")["hits"], 1)
        self.assertEqual(replay([(0, ((0, 1), (0, 2)))], 1, "lru")["status"], "infeasible")

    def test_future_oracle(self):
        batches = [(0, ((0, k),)) for k in (1, 2, 3, 1, 2, 3)]
        self.assertLess(replay(batches, 2, "belady")["misses"], replay(batches, 2, "lru")["misses"])

    def test_invalid_trace(self):
        with self.assertRaises(ValueError):
            self.trace([{"bank": 0, "layer": 0, "experts": [True]}])
