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

class InferenceProtocolTests(unittest.TestCase):
    def events(self):
        phases=[{"event":kind,"model_bytes":m,"context_bytes":c,"compute_bytes":x,"footprint_bytes":32*g.MIB}
                for kind,m,c,x in [("model_loaded",8,0,0),("context_ready",8,4,2),("released",0,0,0)]]
        return phases[:2]+[{"event":"prefill","prompt_tokens":8,"compute_us":100000},
                          {"event":"token","index":1,"token_id":42,"compute_us":0},
                          {"event":"token","index":2,"token_id":43,"compute_us":200000},
                          {"event":"generation_done","generated":2,"stop":"eog","terminal_compute_us":200000}]+phases[2:]
    def run_events(self,events,generate):
        class Channel:
            def __init__(self):self.sent=[]
            def send(self,s):self.sent.append(s)
            def receive(self):return events.pop(0)
        ch=Channel()
        report={"allocations":[],"phases":{}}
        g.protocol(ch,report,lambda **kw:sample(),lambda n:None,lambda:None,generate=generate)
        return report,ch
    def test_bounded_inference(self):
        report,ch=self.run_events(self.events(),True)
        self.assertTrue(report["inference_exercised"])
        self.assertTrue(report["generation"]["complete"])
        self.assertEqual(len(report["generation"]["tokens"]),2)
        self.assertEqual(ch.sent[-1],"continue released")
    def test_load_only_rejects_decode(self):
        with self.assertRaises(g.Refusal):
            self.run_events(self.events(),False)
    def test_reject_invalid_token_index(self):
        e=self.events()
        e[3]["index"]=2
        with self.assertRaises(g.Refusal):
            self.run_events(e,True)

class FirstGraphTests(unittest.TestCase):
    def test_probe_protocol(self):
        events=[{"event":kind,"model_bytes":m,"context_bytes":c,"compute_bytes":x,"footprint_bytes":32*g.MIB}
                for kind,m,c,x in [("model_loaded",8,0,0),("context_ready",8,4,2)]]
        events += [{"event":"native_stage","name":name} for name in ("tokenize","batch_init","first_graph")]
        events += [{"event":"prefill","prompt_tokens":1,"compute_us":100000},
                   {"event":"native_stage","name":"logits"},{"event":"prefill_probe_done","token_id":42},
                   {"event":"released","model_bytes":0,"context_bytes":0,"compute_bytes":0,"footprint_bytes":32*g.MIB}]
        class Channel:
            def send(self,s): pass
            def receive(self): return events.pop(0)
        report={"allocations":[],"phases":{}}
        g.protocol(Channel(),report,lambda **kw:sample(),lambda n:None,lambda:None,generate=True,one=True)
        self.assertEqual(report["generation"]["sampled_token_id"],42)
        self.assertEqual(report["generation"]["tokens"],[])
        self.assertTrue(report["generation"]["complete"])
    def test_stderr_path_not_exported(self):
        import io
        d=g.NativeDiagnostics(io.BytesIO(b"/private/path/ggml.cpp:123: GGML_ASSERT(x != nullptr) failed\nLAB_NATIVE_EXCEPTION: batch geometry\n"))
        r=d.result()
        self.assertEqual(r["assertions"],[{"file":"ggml.cpp","line":123,"expression":"x != nullptr"}])
        self.assertEqual(r["exception_codes"],["batch geometry"])
        self.assertNotIn("/private",str(r))

class RampTests(unittest.TestCase):
    def probe(self,requested,reported):
        events=[{"event":kind,"model_bytes":m,"context_bytes":c,"compute_bytes":x,"footprint_bytes":32*g.MIB}
                for kind,m,c,x in [("model_loaded",8,0,0),("context_ready",8,4,2)]]
        events += [{"event":"native_stage","name":name} for name in ("tokenize","batch_init","first_graph")]
        events += [{"event":"prefill","prompt_tokens":reported,"compute_us":100000},
                   {"event":"native_stage","name":"logits"},{"event":"prefill_probe_done","token_id":42},
                   {"event":"released","model_bytes":0,"context_bytes":0,"compute_bytes":0,"footprint_bytes":32*g.MIB}]
        class Channel:
            def send(self,s): pass
            def receive(self): return events.pop(0)
        report={"allocations":[],"phases":{}}
        g.protocol(Channel(),report,lambda **kw:sample(),lambda n:None,lambda:None,generate=True,probe_tokens=requested)
        return report
    def test_exact_prefill_sizes(self):
        for size in (1,4,8,32):
            with self.subTest(size=size):
                self.assertEqual(self.probe(size,size)["generation"]["prompt_tokens"],size)
    def test_mismatch_refused(self):
        with self.assertRaises(g.Refusal):
            self.probe(8,4)
        with self.assertRaises(g.Refusal):
            self.probe(16,16)

class ChunkedTests(unittest.TestCase):
    def run_chunks(self,n=4,total=400):
        phases=[{"event":kind,"model_bytes":m,"context_bytes":c,"compute_bytes":x,"footprint_bytes":32*g.MIB}
                for kind,m,c,x in [("model_loaded",8,0,0),("context_ready",8,4,2),("released",0,0,0)]]
        events=phases[:2]+[{"event":"native_stage","name":name} for name in ("tokenize","batch_init","first_graph")]
        events += [{"event":"prefill_chunk","index":i+1,"tokens":8,"compute_us":100} for i in range(n)]
        events += [{"event":"prefill","prompt_tokens":32,"compute_us":total},{"event":"native_stage","name":"logits"},
                   {"event":"prefill_probe_done","token_id":42}]+phases[2:]
        class Channel:
            def send(self,s): pass
            def receive(self): return events.pop(0)
        report={"allocations":[],"phases":{}}
        g.protocol(Channel(),report,lambda **kw:sample(),lambda n:None,lambda:None,generate=True,probe_tokens=32,chunked=True)
        return report
    def test_exact_chunk_completion(self):
        self.assertEqual(len(self.run_chunks()["prefill_chunks"]),4)
    def test_missing_or_mismatched_chunks(self):
        for n,total in ((3,300),(4,401),(5,500)):
            with self.assertRaises(g.Refusal):
                self.run_chunks(n,total)

class BoundaryGenerationTests(unittest.TestCase):
    def test_short_final_chunk_then_decode(self):
        phases=[{"event":kind,"model_bytes":m,"context_bytes":c,"compute_bytes":x,"footprint_bytes":32*g.MIB}
                for kind,m,c,x in [("model_loaded",8,0,0),("context_ready",8,4,2),("released",0,0,0)]]
        events=phases[:2]+[{"event":"native_stage","name":name} for name in ("tokenize","batch_init","first_graph")]
        events += [{"event":"prefill_chunk","index":1,"tokens":8,"compute_us":100},
                   {"event":"prefill_chunk","index":2,"tokens":3,"compute_us":200},
                   {"event":"prefill","prompt_tokens":11,"compute_us":300},{"event":"native_stage","name":"logits"},
                   {"event":"token","index":1,"token_id":42,"compute_us":0},
                   {"event":"token","index":2,"token_id":43,"compute_us":100},
                   {"event":"generation_done","generated":2,"stop":"eog","terminal_compute_us":100}]+phases[2:]
        class Channel:
            def send(self,s): pass
            def receive(self): return events.pop(0)
        report={"allocations":[],"phases":{}}
        g.protocol(Channel(),report,lambda **kw:sample(),lambda n:None,lambda:None,generate=True,chunked=True)
        self.assertEqual(report["generation"]["prompt_tokens"],11)
        self.assertEqual(len(report["generation"]["tokens"]),2)
    def test_moe_geometry_diagnostics(self):
        import io
        d=g.NativeDiagnostics(io.BytesIO(b"LAB_MOE_SLOT_REJECT layer=39 tokens=0 routed=8 experts=128 slots=64 reason=zero_tokens\nLAB_MOE_LOOKUP_REJECT layer=39 tokens=0 routed=8 reason=slot_map\n"))
        r=d.result()
        self.assertEqual(r["moe_slot_rejections"][0]["reason"],"zero_tokens")
        self.assertEqual(r["moe_lookup_rejections"][0]["layer"],39)

class ProfileTests(unittest.TestCase):
    def test_fixed_profiles(self):
        self.assertEqual(g.profile_config("serial-2g")["expert_cache_mib"],2048)
        self.assertEqual(g.profile_config("pipeline-4w")["io_workers"],4)
        self.assertFalse(g.profile_config("serial-1g")["io_pipeline"])
        for name in ("serial-4g","pipeline-8w",None):
            with self.assertRaises(g.Refusal): g.profile_config(name)
    def test_batched_upload_profile_and_evidence(self):
        self.assertTrue(g.profile_config("pipeline-batched-2w")["batched_upload"])
        self.assertFalse(g.profile_config("pipeline-2w")["batched_upload"])
        line="korgis_qwen_cache_pread: logical_bytes = 100, staging_bytes = 64, read_ranges = 2, expert_slabs = 4, pipeline = 1, workers = 2, cumulative_read_us = 15, upload_us = 3, file_only = 1"
        summary=g.io_summary(line+"\nkorgis_qwen_upload_fences: batched = 1, chunks = 3, fences = 1")
        self.assertEqual(summary["upload_fences"],1)
        self.assertTrue(summary["batched_upload"])
        self.assertIsNone(g.io_summary(line+"\nkorgis_qwen_upload_fences: batched = 0, chunks = 3, fences = 1"))

    def test_guarded_comparison_requires_exclusive_streaming(self):
        from types import SimpleNamespace
        for fields in ({"comparison":None,"profile":"pipeline-2w","require_single_runner":True},
                       {"comparison":"smoke","profile":"official-lazy","require_single_runner":True},
                       {"comparison":"smoke","profile":"pipeline-2w","require_single_runner":False}):
            with self.assertRaisesRegex(g.Refusal,"invalid_guarded_streaming_comparison"):
                g.run(SimpleNamespace(command="guarded-infer",guarded_streaming_artifact=True,**fields))

    def test_three_wave_profile(self):
        config=g.profile_config("prefill-compact-3w")
        self.assertEqual(config["compact_wave_limit"],3)
        self.assertEqual(config["ubatch"],32)
        self.assertEqual(g.profile_config("prefill-compact")["compact_wave_limit"],2)
        self.assertEqual(g.profile_config("pipeline-2w")["compact_wave_limit"],0)

    def test_io_summary(self):
        line="korgis_qwen_cache_pread: logical_bytes = 100, staging_bytes = 64, read_ranges = 2, expert_slabs = 4, pipeline = 1, workers = 2, cumulative_read_us = 15, upload_us = 3, file_only = 1"
        stats="llama_moe_cache: ubatch <= 8: hits = 3, misses = 1 (0 on the CPU), hit rate = 75.00%, uploaded = 1.00 MiB"
        self.assertEqual(g.io_summary(stats+"\n"+line)["cache_hit_rate"],.75)
        self.assertIsNone(g.io_summary(line+"\n"+line))
        self.assertIsNone(g.io_summary(line.replace("workers = 2","workers = 0")))
        self.assertIsNone(g.io_summary(""))

class MappingRecoveryTests(unittest.TestCase):
    def test_warning_does_not_authorize_another_mapping(self):
        b=sample(); w=sample(native_pressure=2)
        g.guard(w,b,b,allow_mapping_warning=True)
        for row,pending in ((w,g.MIB),(sample(native_pressure=4),0),(sample(native_pressure=None),0),(sample(native_pressure=2,swap_bytes=129*g.MIB),0)):
            with self.assertRaises(g.Refusal): g.guard(row,b,b,pending=pending,allow_mapping_warning=True)
        self.assertFalse(g.stable([b,w,b]))
        self.assertTrue(g.stable([b,b,b]))
    def test_recovers_warning_but_caps_cumulative_time(self):
        r=g.MappingRecovery(); b=sample(); w=sample(native_pressure=2)
        r.check(w,b,0,mapping=True); r.check(b,w,3,mapping=True)
        self.assertEqual(r.recovered,1)
        r.check(w,b,4,mapping=True)
        with self.assertRaisesRegex(g.Refusal,"mapping_warning_timeout"): r.check(w,w,11,mapping=True)
    def test_warning_growth_and_no_mapping(self):
        b=sample(); w=sample(native_pressure=2)
        with self.assertRaises(g.Refusal): g.MappingRecovery().check(w,b,0,mapping=False)
        for row,reason in ((sample(native_pressure=2,pageouts_bytes=5*g.MIB),"mapping_warning_paging_growth"),(sample(native_pressure=2,compressor_bytes=257*g.MIB),"mapping_warning_compressor_growth"),(sample(native_pressure=1,swap_bytes=5*g.MIB),"mapping_warning_paging_growth")):
            r=g.MappingRecovery(); r.check(w,b,0,mapping=True)
            with self.assertRaisesRegex(g.Refusal,reason): r.check(row,w,1,mapping=True)

class IdlePreflightTests(unittest.TestCase):
    def wait(self,samples,reference=None):
        rows=[]; ticks=[0]; it=iter(samples)
        value=g.idle_preflight(rows,lambda:next(it),reference=reference,clock=lambda:ticks[0],sleep=lambda n:ticks.__setitem__(0,ticks[0]+n))
        return rows,value
    def test_waits_until_three_normal_stable_samples(self):
        b=sample(); w=sample(native_pressure=2)
        rows,end=self.wait([w,w,b,b,b])
        self.assertEqual(len(rows),5)
        self.assertEqual(end,b)
    def test_persistent_warning_stops(self):
        with self.assertRaisesRegex(g.Refusal,"preflight_warning_timeout"):
            self.wait([sample(native_pressure=2)]*32)
    def test_critical_unknown_or_paging_are_not_recoverable(self):
        b=sample()
        for row in (sample(native_pressure=4),sample(native_pressure=None),sample(pageouts_bytes=5*g.MIB)):
            with self.assertRaises(g.Refusal): self.wait([b,row])
        with self.assertRaisesRegex(g.Refusal,"preflight_paging_growth"):
            self.wait([sample(swap_bytes=5*g.MIB)],reference=b)
    def test_normal_but_insufficient_pending_metadata_headroom_stops(self):
        with self.assertRaisesRegex(g.Refusal,"preflight_not_stable"):
            self.wait([sample(available_estimate_bytes=g.FLOOR)]*32)

class ReclaimAwareTests(unittest.TestCase):
    def test_stable_warning_eligible_but_critical_and_pending_floor_not(self):
        w=sample(native_pressure=2,compressor_bytes=14*1024*g.MIB)
        g.guard(w,w,w,pending=g.MIB,reclaim_aware=True)
        self.assertTrue(g.stable([w,w,w],reclaim_aware=True))
        self.assertFalse(g.stable([w,w,w]))
        for row in (sample(native_pressure=4),sample(native_pressure=None),sample(native_pressure=2,available_estimate_bytes=g.FLOOR),sample(native_pressure=2,swap_bytes=129*g.MIB)):
            with self.assertRaises(g.Refusal):g.guard(row,w,w,pending=g.MIB,reclaim_aware=True)
    def test_warning_preflight_allowed_only_explicitly(self):
        w=sample(native_pressure=2); ticks=[0]; rows=[]
        self.assertEqual(g.idle_preflight(rows,lambda:w,reclaim_aware=True,clock=lambda:ticks[0],sleep=lambda n:ticks.__setitem__(0,ticks[0]+n)),w)
        self.assertEqual(len(rows),3)
    def test_warning_grant_must_wait_and_recheck_pending(self):
        w=sample(native_pressure=2); calls=[]; m=g.ReclaimMonitor()
        g.qualify_grant(42,lambda **kw:(calls.append(("observe",kw)),w)[1],lambda **kw:(calls.append(("settle",kw)),w)[1],m)
        self.assertEqual(calls,[("observe",{"pending":42}),("settle",{"pending":42})])
        self.assertEqual(m.warning_grants,1)
        def refused(**kw): raise g.Refusal("host_headroom")
        with self.assertRaises(g.Refusal):g.qualify_grant(42,lambda **kw:w,refused,m)
        self.assertEqual(m.warning_grants,1)
    def test_paging_trend_not_absolute_compressor(self):
        m=g.ReclaimMonitor(); w=sample(native_pressure=2,compressor_bytes=14*1024*g.MIB)
        m.check(w,0)
        m.check(sample(native_pressure=2,compressor_bytes=15*1024*g.MIB),1)
        with self.assertRaisesRegex(g.Refusal,"reclaim_paging_growth"):m.check(sample(native_pressure=2,swapouts_bytes=17*g.MIB),2)

class LargerCacheProfilesTests(unittest.TestCase):
    def test_combined_profile(self):
        cfg=g.profile_config("pipeline-2w-2g")
        self.assertEqual(cfg["expert_cache_mib"],2048)
        self.assertEqual(cfg["io_workers"],2)
        self.assertTrue(cfg["io_pipeline"])
        self.assertEqual(g.TOTAL,5*1024*g.MIB)
        self.assertEqual(g.SINGLE,2048*g.MIB)

class CacheBufferHeadroomTests(unittest.TestCase):
    def test_replay_actual_refusal(self):
        w=sample(native_pressure=2,available_estimate_bytes=6180896768,compressor_bytes=16146546688,pageouts_bytes=27131904)
        pending=2144813056+g.PADDING
        with self.assertRaisesRegex(g.Refusal,"host_headroom"):
            g.guard(w,w,w,pending=pending,reclaim_aware=True)
        g.guard(w,w,w,pending=pending,reclaim_aware=True,cache_buffer=True)
        self.assertEqual(g.headroom_required(pending,cache_buffer=True),3*1024*g.MIB+pending)
        for row in (dict(w,native_pressure=4),dict(w,swap_bytes=129*g.MIB),dict(w,available_estimate_bytes=5*g.MIB)):
            with self.assertRaises(g.Refusal):g.guard(row,w,w,pending=pending,reclaim_aware=True,cache_buffer=True)
    def test_scope_and_only_one_buffer(self):
        from copy import deepcopy
        report={"experiment_profile":"serial-2g","effective_config":{"expert_cache_mib":2048},"phases":{"model_loaded":{}},
                "pending_request":{"kind":"buffer","bytes":2144813056},"allocations":[]}
        p=2144813056+g.PADDING
        self.assertTrue(g.eligible_cache_buffer(report,p,True))
        self.assertFalse(g.eligible_cache_buffer(report,p,False))
        self.assertFalse(g.eligible_cache_buffer(report,p-1,True))
        for key,value in (("pending_request",{"kind":"mapping","bytes":2144813056}),("phases",{}),("experiment_profile","serial-1g"),("allocations",[{"request":{"kind":"buffer","bytes":2144813056}}])):
            q=deepcopy(report);q[key]=value
            self.assertFalse(g.eligible_cache_buffer(q,p,True))
    def test_no_relaxation_in_strict_or_small_request(self):
        b=sample()
        for pending,aware in ((g.MIB,True),(g.SINGLE,False)):
            with self.assertRaises(g.Refusal):g.guard(b,b,b,pending=pending,reclaim_aware=aware,cache_buffer=True)

class SweepTests(unittest.TestCase):
    def test_profile_caps_and_modes(self):
        for cache in (4,6,8):
            cfg=g.profile_config(f"pipeline-2w-{cache}g")
            self.assertEqual(cfg["single_cap_bytes"],cache*1024*g.MIB)
            self.assertEqual(cfg["payload_cap_bytes"],(cache+4)*1024*g.MIB)
        self.assertEqual(g.profile_caps("serial-1g"),(g.SINGLE,g.TOTAL))
        self.assertEqual(g.profile_config("prefill-lookahead")["ubatch"],32)
    def test_sweep_headroom_replays_real_refusal_but_respects_floor(self):
        w=sample(native_pressure=2,available_estimate_bytes=6180896768)
        pending=2144813056+g.PADDING
        g.guard(w,w,w,pending=pending,reclaim_aware=True,sweep=True)
        for row in (dict(w,native_pressure=4),dict(w,swap_bytes=g.SWEEP_TRIAL_PAGING+1),dict(w,available_estimate_bytes=g.SWEEP_FLOOR+pending-1)):
            with self.assertRaises(g.Refusal):g.guard(row,w,w,pending=pending,reclaim_aware=True,sweep=True)
        with self.assertRaises(g.Refusal):g.guard(w,w,w,pending=pending,sweep=True)
    def test_large_mapping_limit_remains(self):
        class Channel:
            def send(self,s): pass
            def receive(self):return {"event":"request","id":1,"kind":"mapping","bytes":g.SINGLE+1}
        with self.assertRaises(g.Refusal):g.protocol(Channel(),{"allocations":[],"phases":{}},lambda **kw:sample(),lambda n:None,lambda:None,single_cap=g.MAX_SINGLE,total_cap=g.MAX_TOTAL)

class SweepPagingBudgetTests(unittest.TestCase):
    def test_real_burst_and_hard_limits(self):
        baseline=sample(native_pressure=2,available_estimate_bytes=7563165696,compressor_bytes=16046800896,pageouts_bytes=30408704)
        before=sample(native_pressure=2,available_estimate_bytes=6166265856,compressor_bytes=16242098176,pageouts_bytes=31145984)
        after=sample(native_pressure=2,available_estimate_bytes=5579325440,compressor_bytes=16383016960,pageouts_bytes=31145984,swap_bytes=28966912,swapouts_bytes=28966912)
        strict=g.ReclaimMonitor();strict.check(before,0)
        with self.assertRaisesRegex(g.Refusal,"reclaim_paging_growth"):strict.check(after,.041)
        monitor=g.ReclaimMonitor(sweep=True);monitor.check(before,0);monitor.check(after,.041)
        g.guard(after,baseline,before,reclaim_aware=True,sweep=True)
        with self.assertRaisesRegex(g.Refusal,"reclaim_paging_growth"):
            monitor.check(dict(after,swapouts_bytes=257*g.MIB),1)
        with self.assertRaisesRegex(g.Refusal,"swap_growth"):
            g.guard(dict(after,swap_bytes=513*g.MIB),baseline,before,reclaim_aware=True,sweep=True)
        g.guard(dict(after,swapouts_bytes=700*g.MIB),baseline,before,reclaim_aware=True,sweep=True,campaign=True)
        with self.assertRaisesRegex(g.Refusal,"paging_growth_or_reset"):
            g.guard(dict(after,swapouts_bytes=1025*g.MIB),baseline,before,reclaim_aware=True,sweep=True,campaign=True)
        for row in (dict(after,native_pressure=4),dict(after,available_estimate_bytes=g.SWEEP_FLOOR-1)):
            with self.assertRaises(g.Refusal):g.guard(row,baseline,before,reclaim_aware=True,sweep=True)
