import unittest
import guarded_loader as g
import host

def sample(**changes):
    return {"available_estimate_bytes":8*1024*g.MIB,"total_bytes":32*1024*g.MIB,
            "compressor_bytes":0,"pageouts_bytes":0,"swapouts_bytes":0,"swap_bytes":0,
            "native_pressure":1}|changes

class GuardTests(unittest.TestCase):
    def test_refuses_pressure_and_paging(self):
        b=sample()
        g.guard(b,b,b,pending=g.MIB)
        for row in (sample(native_pressure=2),sample(swap_bytes=129*g.MIB),
                    sample(pageouts_bytes=None),sample(available_estimate_bytes=g.FLOOR)):
            with self.assertRaises(g.Refusal):
                g.guard(row,b,b,pending=g.MIB)
    def test_stability(self):
        b=sample()
        self.assertTrue(g.stable([b,b,b]))
        self.assertFalse(g.stable([b,b,sample(compressor_bytes=65*g.MIB)]))
    def test_vm(self):
        r=host.parse_vm("Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 1.\nPages inactive: 2.\nPages speculative: 3.\nPageouts: 4.\n")
        self.assertEqual(r["available_estimate_bytes"],6*16384)
        self.assertEqual(r["pageouts_bytes"],4*16384)
        self.assertIsNone(r["swapouts_bytes"])
    def test_protocol(self):
        fp=32*g.MIB
        phases=[{"event":kind,"model_bytes":m,"context_bytes":c,"compute_bytes":x,"footprint_bytes":fp}
                for kind,m,c,x in [("model_loaded",8,0,0),("context_ready",8,4,2),("released",0,0,0)]]
        events=[{"event":"request","id":1,"kind":"mapping","bytes":8*g.MIB},
                {"event":"allocated","id":1,"bytes":8*g.MIB,"footprint_bytes":fp}]+phases
        class Channel:
            def __init__(self): self.sent=[]
            def send(self,x): self.sent.append(x)
            def receive(self): return events.pop(0)
        ch=Channel()
        report={"allocations":[],"phases":{}}
        g.protocol(ch,report,lambda **kw:sample(),lambda n:None,lambda:None)
        self.assertEqual(ch.sent,["begin","admit 1","continue 1","continue model_loaded","continue context_ready","continue released"])
    def test_oversize_never_granted(self):
        class Channel:
            def __init__(self): self.sent=[]
            def send(self,x): self.sent.append(x)
            def receive(self): return {"event":"request","id":1,"kind":"buffer","bytes":g.SINGLE+1}
        ch=Channel()
        with self.assertRaises(g.Refusal):
            g.protocol(ch,{"allocations":[],"phases":{}},lambda **kw:sample(),lambda n:None,lambda:None)
        self.assertEqual(ch.sent,["begin"])

class WorkerTests(unittest.TestCase):
    def test_worker_count(self):
        from unittest.mock import patch
        with patch("host.subprocess.check_output",return_value="/a/Runner.Listener\n/a/Runner.Worker\n/b/Runner.Worker\n"):
            self.assertEqual(host.runner_workers(),2)
        with patch("host.subprocess.check_output",side_effect=OSError):
            self.assertIsNone(host.runner_workers())
