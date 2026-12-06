import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import verify_inputs as v
import serve_ui

class InputTests(unittest.TestCase):
    def test_hash_and_symlink(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"f"
            p.write_bytes(b"abc")
            self.assertEqual(v.digest_file(p,3)[0],hashlib.sha256(b"abc").hexdigest())
            with self.assertRaises(ValueError):
                v.digest_file(p,4)
            link=Path(d)/"link"
            link.symlink_to(p)
            with self.assertRaises(ValueError):
                v.digest_file(link)

    def test_manifest_both_shards(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)
            for name,b in zip(v.SHARD_NAMES,(b"first",b"second")):
                (p/name).write_bytes(b)
            files=[{"sha256":hashlib.sha256(b).hexdigest(),"size_bytes":len(b)} for b in (b"first",b"second")]
            expected=v.manifest_digest(files)
            with patch.object(v,"SHARD_SIZES",(5,6)),patch.object(v,"MANIFEST",expected):
                self.assertEqual(v.verify_bundle(p/v.SHARD_NAMES[0])["manifest_sha256"],expected)
                (p/v.SHARD_NAMES[1]).write_bytes(b"change")
                with self.assertRaises(ValueError):
                    v.verify_bundle(p/v.SHARD_NAMES[0])

    def test_report_listing(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            raw=root/"results/raw"
            raw.mkdir(parents=True)
            run="a"*32
            record={"schema":"inference-efficiency-run/v1","run_id":run,"status":"observed",
                    "metrics":{"decode_tps":10},"private_path":"/private"}
            (raw/(run+".json")).write_text(json.dumps(record))
            (raw/"bad.json").write_text(json.dumps(record))
            self.assertEqual(len(serve_ui.reports(root)),1)
            self.assertNotIn("private_path",serve_ui.reports(root)[0])

if __name__=="__main__":
    unittest.main()
