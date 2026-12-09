from pathlib import Path
import tempfile
import unittest
import dwarfstar_benchmark as d

class DwarfStarBenchmarkTests(unittest.TestCase):
    def test_native_flags_and_plan(self):
        self.assertEqual(len(d.plan()),10)
        root=Path("/tmp/ds4")
        a=d.command(root,Path("/tmp/model.gguf"),Path("/tmp/metrics.csv"),"auto","smoke")
        self.assertIn("--ssd-streaming",a)
        self.assertNotIn("--ngrams-in-ram",a)
        self.assertNotIn("--mtp",a)
        self.assertNotIn("--ssd-streaming-cache-experts",a)
        self.assertEqual(d.command(root,Path("/tmp/model.gguf"),Path("/tmp/metrics.csv"),"4","document")[-2:],
                         ["--ssd-streaming-cache-experts","4GB"])
        with self.assertRaises(ValueError):d.command(root,root,root,"64","smoke")
    def test_csv_validates_exact_frontier(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/"result.csv"
            header=",".join(d.FIELDS)+"\n"
            p.write_text(header+"128,128,100.0,64,20.0,50.0,63,21.0,2048\n")
            self.assertEqual(d.metrics(p,"smoke")["gen_tps"],20)
            with self.assertRaises(ValueError):d.metrics(p,"document")
            p.write_text(header+"128,128,nan,64,20,50,63,21,2048\n")
            with self.assertRaises(ValueError):d.metrics(p,"smoke")
    def test_not_a_quality_gate(self):
        self.assertEqual(d.MODEL,"Qwen4-35B-A3B-Q4_K-Routed-BF16.gguf")
        self.assertEqual(d.MODEL_SIZE,65350746112)
        self.assertEqual(d.MODEL_SHA256,"53075caab1fd45822600dddcfe3ffcf9ba4de7b10ebcafacf9b69a1e47bb64b3")
