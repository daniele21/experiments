"""Independent actual-load diagnostic. No inference or serving authorization."""
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import platform
import re
import threading
import selectors
import signal
import subprocess
import tempfile
import sys
import time
import uuid

import host
import verify_inputs as vi

MIB=host.MIB
FLOOR=4*1024*MIB
METADATA=768*MIB
SINGLE=2048*MIB
TOTAL=5*1024*MIB
PADDING=65536
CACHE_BUFFER_FLOOR=3*1024*MIB
CACHE_BUFFER_MIN=1792*MIB
MAX_SINGLE=8192*MIB
MAX_TOTAL=12*1024*MIB
SWEEP_FLOOR=2048*MIB
SWEEP_TRIAL_PAGING=512*MIB
SWEEP_CAMPAIGN_PAGING=1024*MIB
SWEEP_WINDOW_SECONDS=5
SWEEP_WINDOW_BYTES=256*MIB
SWEEP_HASH_PAGING=64*MIB
PROFILES={"serial-1g":(1024,0),"serial-2g":(2048,0),"pipeline-1w":(1024,1),"pipeline-2w":(1024,2),"pipeline-batched-2w":(1024,2),"pipeline-4w":(1024,4),"pipeline-2w-2g":(2048,2),
          "pipeline-2w-4g":(4096,2),"pipeline-2w-6g":(6144,2),"pipeline-2w-8g":(8192,2),
          "prefill-adaptive":(1024,2),"prefill-compact":(1024,2),"prefill-compact-3w":(1024,2),"prefill-lookahead":(1024,2),"pipeline-predictive-2w":(1024,2)}
PREFILL_MODES={"prefill-adaptive":"adaptive","prefill-compact":"compact","prefill-compact-3w":"compact","prefill-lookahead":"lookahead"}

def profile_caps(name):
    cache,_=PROFILES[name]
    return max(SINGLE,cache*MIB),TOTAL if cache==1024 else (cache+4096)*MIB

def profile_config(name):
    if not isinstance(name,str) or name not in PROFILES:
        raise Refusal("invalid_experiment_profile")
    cache,workers=PROFILES[name]
    mode=PREFILL_MODES.get(name,"standard")
    single,total=profile_caps(name)
    return {"ctx":1024,"batch":32,"ubatch":32 if mode!="standard" else 8,"expert_cache_mib":cache,
            "file_only_moe":True,"file_only_ple":True,"io_pipeline":bool(workers),
            "io_workers":workers,"batched_upload":name=="pipeline-batched-2w","adaptive_prefill":mode!="standard",
            "predictive_lookahead":name=="pipeline-predictive-2w",
            "prefill_mode":mode,"compact_wave_limit":3 if name=="prefill-compact-3w" else 2 if mode in ("compact","lookahead") else 0,"single_cap_bytes":single,"payload_cap_bytes":total}

def io_summary(raw):
    # Match the cache owner's final bounded summary. Counts are logical
    # selected reads, not physical SSD traffic; cumulative worker time is
    # not elapsed wall time. Missing values remain unavailable.
    names=("logical_bytes","staging_bytes","read_ranges","expert_slabs","pipeline","workers","cumulative_read_us","upload_us","file_only")
    pattern=r"korgis_qwen_cache_pread: "+", ".join(n+r" = (\d+)" for n in names)
    matches=list(re.finditer(pattern,raw))
    if len(matches)!=1:
        return None
    data={n:int(v) for n,v in zip(names,matches[0].groups())}
    if data["pipeline"] not in (0,1) or data["file_only"]!=1 or data["workers"] not in (0,1,2,4) or bool(data["workers"])!=bool(data["pipeline"]):
        return None
    fences=list(re.finditer(r"korgis_qwen_upload_fences: batched = (\d+), chunks = (\d+), fences = (\d+)",raw))
    if fences:
        if len(fences)!=1:
            return None
        mode,chunks,syncs=map(int,fences[0].groups())
        if mode not in (0,1) or not 0<=syncs<=chunks or (mode==0 and syncs!=chunks) or (chunks and not syncs):
            return None
        data.update(batched_upload=bool(mode),upload_chunks=chunks,upload_fences=syncs)
    predicted=list(re.finditer(r"LAB_PREDICTIVE_LOOKAHEAD failures=(\d+)",raw))
    if predicted:
        ahead=list(re.finditer(r"korgis_qwen_wave_lookahead: reserved_bytes = (\d+), jobs = (\d+), prefetched_bytes = (\d+), reused_bytes = (\d+), wait_us = (\d+)",raw))
        if len(predicted)!=1 or len(ahead)!=1:return None
        reserved,jobs,prefetched,reused,wait=map(int,ahead[0].groups())
        failures=int(predicted[0][1])
        if not 0<reserved<=16*MIB or data["staging_bytes"]>64*MIB or failures>jobs or reused>prefetched or prefetched>jobs*reserved or prefetched>data["logical_bytes"]:
            return None
        data.update(predictive_prefetch={"reserved_bytes":reserved,"jobs":jobs,
            "prefetched_bytes":prefetched,"reused_bytes":reused,"wasted_bytes":prefetched-reused,
            "wait_us":wait,"failed_jobs":failures})
    counts=list(re.finditer(r"llama_moe_cache: ubatch\s+(?:<= 8|> 8): hits = (\d+), misses = (\d+) \((\d+) on the CPU\)",raw))
    if counts:
        data.update(cache_hits=sum(int(m[1]) for m in counts),cache_misses=sum(int(m[2]) for m in counts),cpu_misses=sum(int(m[3]) for m in counts))
        total=data["cache_hits"]+data["cache_misses"]
        data["cache_hit_rate"]=data["cache_hits"]/total if total else None
    return data

KEYS=("available_estimate_bytes","compressor_bytes","pageouts_bytes","swapouts_bytes","swap_bytes","total_bytes")

class Refusal(ValueError):
    pass

def headroom_required(pending,*,cache_buffer=False,sweep=False):
    if sweep:
        return SWEEP_FLOOR+pending
    if cache_buffer:
        if not CACHE_BUFFER_MIN<=pending<=SINGLE+PADDING:
            raise Refusal("invalid_cache_buffer_geometry")
        return CACHE_BUFFER_FLOOR+pending
    return FLOOR+(3*pending+1)//2

def eligible_cache_buffer(report,pending,reclaim_aware):
    request=report.get("pending_request") or {}
    phases=report.get("phases",{})
    return (reclaim_aware and report.get("experiment_profile") in ("serial-2g","pipeline-2w-2g")
            and report.get("effective_config",{}).get("expert_cache_mib")==2048
            and request.get("kind")=="buffer" and type(request.get("bytes")) is int
            and CACHE_BUFFER_MIN<=request["bytes"]<=SINGLE
            and pending==request["bytes"]+PADDING
            and "model_loaded" in phases and "context_ready" not in phases
            and not any(CACHE_BUFFER_MIN<=a["request"]["bytes"]<=SINGLE and a["request"]["kind"]=="buffer" for a in report.get("allocations",[])))

def guard(current,baseline,previous,*,pending=0,allow_mapping_warning=False,reclaim_aware=False,cache_buffer=False,sweep=False,campaign=False):
    if campaign and not sweep:
        raise Refusal("invalid_campaign_policy")
    if any(type(r.get(k)) is not int or r[k]<0 for r in (current,baseline,previous) for k in KEYS):
        raise Refusal("host_counters_unavailable")
    if current.get("native_pressure")!=1 and not (current.get("native_pressure")==2 and (reclaim_aware or (allow_mapping_warning and pending==0))):
        raise Refusal("native_pressure_not_normal")
    if current["total_bytes"]!=baseline["total_bytes"] or current["available_estimate_bytes"]>current["total_bytes"]:
        raise Refusal("host_geometry_invalid")
    if (cache_buffer or sweep) and not reclaim_aware:
        raise Refusal("invalid_cache_buffer_policy")
    if current["available_estimate_bytes"]<headroom_required(pending,cache_buffer=cache_buffer,sweep=sweep):
        raise Refusal("host_headroom")
    paging_cap=SWEEP_CAMPAIGN_PAGING if campaign else SWEEP_TRIAL_PAGING if sweep else 128*MIB
    for k in ("pageouts_bytes","swapouts_bytes"):
        if current[k]<previous[k] or current[k]-baseline[k]>paging_cap:
            raise Refusal("paging_growth_or_reset")
    if current["swap_bytes"]-baseline["swap_bytes"]>paging_cap:
        raise Refusal("swap_growth")

WARNING_SECONDS=10
WARNING_PAGING=4*MIB
WARNING_COMPRESSOR=256*MIB

class MappingRecovery:
    """Only for an already admitted mapping; never authorize work on warning."""
    def __init__(self):
        self.started=None
        self.first=None
        self.before=None
        self.samples=0
        self.recovered=0
        self.spent=0.0
    def check(self,row,previous,now,*,mapping):
        if row.get("native_pressure")==2:
            if not mapping:
                raise Refusal("native_pressure_not_normal")
            if self.started is None:
                self.started=now
                self.first=row
                self.before=previous
            self.samples+=1
            if self.spent+now-self.started>=WARNING_SECONDS:
                raise Refusal("mapping_warning_timeout")
            if any(row[k]-self.before[k]>WARNING_PAGING for k in ("swap_bytes","pageouts_bytes","swapouts_bytes")):
                raise Refusal("mapping_warning_paging_growth")
            if row["compressor_bytes"]-self.first["compressor_bytes"]>WARNING_COMPRESSOR:
                raise Refusal("mapping_warning_compressor_growth")
        elif self.started is not None:
            # Also check the transition sample; do not hide paging during recovery.
            if self.spent+now-self.started>=WARNING_SECONDS:
                raise Refusal("mapping_warning_timeout")
            if any(row[k]-self.before[k]>WARNING_PAGING for k in ("swap_bytes","pageouts_bytes","swapouts_bytes")):
                raise Refusal("mapping_warning_paging_growth")
            if row["compressor_bytes"]-self.first["compressor_bytes"]>WARNING_COMPRESSOR:
                raise Refusal("mapping_warning_compressor_growth")
            self.spent+=now-self.started
            self.started=self.first=self.before=None
            self.recovered+=1

def stable(rows,*,reclaim_aware=False):
    if len(rows)<3:
        return False
    tail=rows[-3:]
    first=tail[0]
    allowed=(1,2) if reclaim_aware else (1,)
    return (first.get("native_pressure") in allowed and all(r.get("native_pressure")==first["native_pressure"] for r in tail)
            and max(r["compressor_bytes"] for r in tail)-first["compressor_bytes"]<=64*MIB
            and first["available_estimate_bytes"]-min(r["available_estimate_bytes"] for r in tail)<=128*MIB
            and all(max(r[k] for r in tail)-first[k]<=MIB for k in ("swap_bytes","pageouts_bytes","swapouts_bytes")))

PREFLIGHT_WAIT_SECONDS=60
PREFLIGHT_PAGING=4*MIB

def idle_preflight(rows, sample, *, reference=None, reclaim_aware=False, sweep=False, clock=time.monotonic, sleep=time.sleep):
    """Observe only: no child, hash, new memory grant or OS memory manipulation.
    Require three stable normal samples (or stable warning in the explicit
    reclaim-aware experiment), not merely a large available estimate.
    Retain the original reference across bundle verification.
    """
    started=clock()
    paging_cap=SWEEP_HASH_PAGING if sweep and reference is not None else PREFLIGHT_PAGING
    previous=reference
    for i in range(32):
        row=sample()
        rows.append({"elapsed_s":clock()-started,**row})
        if reference is None:
            reference=row
        if previous is None:
            previous=row
        guard(row,reference,previous,allow_mapping_warning=True,reclaim_aware=reclaim_aware,sweep=sweep)
        if any(row[k]-reference[k]>paging_cap for k in ("swap_bytes","swapouts_bytes","pageouts_bytes")):
            raise Refusal("preflight_paging_growth")
        previous=row
        if len(rows)>=3 and stable(rows,reclaim_aware=reclaim_aware) and all(r["available_estimate_bytes"]>=headroom_required(METADATA,sweep=sweep) for r in rows[-3:]):
            return row
        if clock()-started>=PREFLIGHT_WAIT_SECONDS or i==31:
            break
        sleep(min(2,max(0,PREFLIGHT_WAIT_SECONDS-(clock()-started))))
    raise Refusal("preflight_warning_timeout" if row.get("native_pressure")==2 else "preflight_not_stable")

RECLAIM_PAGING_WINDOW_SECONDS=3
RECLAIM_PAGING_WINDOW_BYTES=16*MIB

class ReclaimMonitor:
    """Track actual paging while warning persists; compression alone is not refusal."""
    def __init__(self,*,sweep=False):
        self.window_seconds=SWEEP_WINDOW_SECONDS if sweep else RECLAIM_PAGING_WINDOW_SECONDS
        self.window_bytes=SWEEP_WINDOW_BYTES if sweep else RECLAIM_PAGING_WINDOW_BYTES
        self.rows=[]
        self.warning_samples=0
        self.warning_grants=0
    def check(self,row,now):
        if row.get("native_pressure")==2:
            self.warning_samples+=1
        self.rows.append((now,row))
        while len(self.rows)>1 and self.rows[1][0]<=now-self.window_seconds:
            self.rows.pop(0)
        if any(r["native_pressure"]==2 for _,r in self.rows):
            reference=self.rows[0][1]
            if any(row[k]-reference[k]>self.window_bytes for k in ("swap_bytes","swapouts_bytes","pageouts_bytes")):
                raise Refusal("reclaim_paging_growth")

def qualify_grant(size,observe,settle,monitor):
    # The native child is blocked waiting for admit. Recheck pending
    # headroom throughout a warning stability window before granting.
    row=observe(pending=size)
    if row["native_pressure"]==2:
        row=settle(pending=size)
        if row["native_pressure"]==2:
            monitor.warning_grants+=1

def artifact(directory,source,tree,sha,*,generate=False,comparison_kind=None):
    root=Path(directory).expanduser().resolve()
    binary=root/"korgis-qwen4-guarded-loader"
    receipt=root/"identity.json"
    if receipt.is_symlink() or receipt.stat().st_size>8192 or not all(vi.ishex(v,n) for v,n in ((source,40),(tree,40),(sha,64))):
        raise Refusal("loader_receipt_invalid")
    expected={"schema":"experiments-qwen4-guarded-loader-artifact-v1",
              "single_cap_bytes":SINGLE,"payload_cap_bytes":TOTAL,
              "experiments_checkout_commit":source,"experiments_checkout_tree":tree,
              "upstream_commit":vi.UPSTREAM,"binary_sha256":sha,
              "scope":"isolated_actual_load_only","inference_exercised":False,"serving_authorized":False}
    if generate:
        expected.update(schema="experiments-qwen4-guarded-loader-artifact-v10",single_cap_bytes=MAX_SINGLE,payload_cap_bytes=MAX_TOTAL,
                        scope="isolated_load_or_bounded_inference",max_generated_tokens=64,prefill_probe_tokens=[1,4,8,32],chunked_prefill_32=True,chunked_generation=True,boundary_outputs_probe=True,zero_output_graph_candidate=True,experiment_profiles=list(PROFILES),profile_caps="cache-plus-4g-v1",prefill_modes=True)
    if comparison_kind:
        expected={"schema":"experiments-qwen4-comparison-artifact/v1","kind":comparison_kind,
                  "native_tree":tree,"upstream_commit":vi.UPSTREAM,"binary_sha256":sha}
    if json.loads(receipt.read_text())!=expected or vi.digest_file(binary)[0]!=sha:
        raise Refusal("loader_identity_mismatch")
    return binary

class NativeDiagnostics:
    """Drain stderr continuously; retain only bounded, path-free diagnostic facts."""
    LIMIT=32768
    def __init__(self, stream):
        self.stream=stream
        self.tail=bytearray()
        self.bytes_read=0
        self.thread=threading.Thread(target=self.drain,daemon=True)
        self.thread.start()
    def drain(self):
        try:
            while chunk:=self.stream.read(4096):
                self.bytes_read+=len(chunk)
                self.tail.extend(chunk)
                del self.tail[:-self.LIMIT]
        except OSError:
            pass
    def result(self):
        self.thread.join(timeout=2)
        raw=bytes(self.tail).decode("utf-8",errors="replace")
        # No raw stderr: source basenames/lines, assertion expressions limited to code
        # characters, fixed exception codes and known native error categories only.
        assertions=[]
        for m in re.finditer(r"([A-Za-z0-9_.-]+\.(?:cpp|c|h|metal)):(\d+):?[^\n]*?GGML_ASSERT\(([^\n]{1,180})\)",raw):
            expr=m[3]
            if re.fullmatch(r"[A-Za-z0-9_ .!=<>|&+*/%()\[\]:,-]+",expr):
                assertions.append({"file":m[1],"line":int(m[2]),"expression":expr})
        exception_codes=[]
        for m in re.finditer(r"LAB_NATIVE_EXCEPTION: ([a-zA-Z0-9 _:-]{1,180})$",raw,re.M):
            exception_codes.append(m[1])
        categories=[label for label,needle in (
            ("ggml_assert","GGML_ASSERT"),("metal_error","Metal error"),
            ("segmentation_fault","Segmentation fault"),("abort","Abort trap"),
            ("graph_escape","escaped the"),("allocation_thread","unqualified allocation thread"),
            ("decode_error","decode failed"),("cache_error","cache pread")) if needle in raw]
        slot_rejections=[{"layer":int(m[1]),"tokens":int(m[2]),"routed":int(m[3]),"experts":int(m[4]),"slots":int(m[5]),"reason":m[6]} for m in re.finditer(r"LAB_MOE_SLOT_REJECT layer=(\d+) tokens=(\d+) routed=(\d+) experts=(\d+) slots=(\d+) reason=(zero_tokens|batch_limit|slot_capacity)",raw)][-8:]
        lookup_rejections=[{"layer":int(m[1]),"tokens":int(m[2]),"routed":int(m[3]),"reason":m[4]} for m in re.finditer(r"LAB_MOE_LOOKUP_REJECT layer=(\d+) tokens=(\d+) routed=(\d+) reason=(lora|slot_map|expert_binding|matmul_support|row_lookup_support)",raw)][-8:]
        geometry=list(re.finditer(r"LAB_CONTEXT_UBATCH requested=(\d+) actual=(\d+)",raw))
        context_ubatch={"requested":int(geometry[0][1]),"actual":int(geometry[0][2])} if len(geometry)==1 else None
        return {"context_ubatch":context_ubatch,"cache_io":io_summary(raw),"moe_slot_rejections":slot_rejections,"moe_lookup_rejections":lookup_rejections,"stderr_bytes":self.bytes_read,"stderr_tail_truncated":self.bytes_read>self.LIMIT,
                "stderr_drain_complete":not self.thread.is_alive(),"assertions":assertions[-8:],
                "exception_codes":exception_codes[-8:],"categories":categories}

class Channel:
    def __init__(self,child,observe):
        self.child=child
        self.observe=observe
        self.buffer=bytearray()
    def send(self,s):
        self.child.stdin.write((s+"\n").encode())
        self.child.stdin.flush()
    def receive(self):
        end=time.monotonic()+30
        with selectors.DefaultSelector() as selector:
            selector.register(self.child.stdout,selectors.EVENT_READ)
            while b"\n" not in self.buffer:
                self.observe()
                if time.monotonic()>=end:
                    raise Refusal("stage_timeout")
                if not selector.select(.2):
                    continue
                chunk=os.read(self.child.stdout.fileno(),4096)
                if not chunk:
                    raise Refusal("unexpected_eof")
                self.buffer.extend(chunk)
                if len(self.buffer)>32768:
                    raise Refusal("protocol_output_limit")
        line,_,self.buffer=self.buffer.partition(b"\n")
        value=json.loads(line)
        if not isinstance(value,dict):
            raise Refusal("invalid_protocol")
        self.observe()
        return value

def protocol(channel,report,observe,permit,settle,*,generate=False,one=False,probe_tokens=None,chunked=False,before_grant=None,single_cap=SINGLE,total_cap=TOTAL,comparison=None):
    if chunked and (probe_tokens not in (None,32) or not generate):
        raise Refusal("invalid_chunked_probe")
    if one and probe_tokens is None:
        probe_tokens=1
    if probe_tokens is not None and (type(probe_tokens) is not int or probe_tokens not in (1,4,8,32) or not generate):
        raise Refusal("invalid_prefill_probe_size")
    one=probe_tokens is not None
    sequence=0
    requested=0
    allowance=METADATA
    phase="model_loaded"
    tokens=[]
    prefill=None
    stages=[]
    chunks=[]
    document=comparison=="document"
    chunk_size=32 if document else 8
    expected_prompt=10 if comparison=="smoke" else None
    load_start=time.monotonic()
    request_start=None
    channel.send("begin")
    if not comparison:
        settle()
    while True:
        event=channel.receive()
        kind=event.get("event")
        if kind=="native_refusal":
            size=event.get("bytes")
            if (set(event)!={"event","reason","bytes"} or event.get("reason")!="allocation_cap"
                    or type(size) is not int or not 0<size<2**63):
                raise Refusal("invalid_native_refusal")
            report["native_refusal"]={"reason":"allocation_cap","requested_bytes":size,
                                      "single_cap_bytes":single_cap,"total_cap_bytes":total_cap}
            raise Refusal("native_allocation_cap")
        if kind=="request":
            size=event.get("bytes")
            if (phase=="released" or set(event)!={"event","id","kind","bytes"}
                or type(event["id"]) is not int or event["id"]!=sequence+1
                or event["kind"] not in ("buffer","mapping") or type(size) is not int
                or not 0<size<=(SINGLE if event["kind"]=="mapping" else single_cap) or requested+size>total_cap or sequence>=512):
                raise Refusal("invalid_allocation_request")
            report["pending_request"]=event
            if comparison and sequence==0:
                # The child can still be reading metadata immediately after
                # begin. Observe that work continuously, then require the
                # same stable window with the child paused at its first grant.
                settle(pending=size+PADDING)
            elif before_grant is None:
                observe(pending=size+PADDING)
            else:
                before_grant(size+PADDING)
            sequence+=1
            requested+=size
            allowance+=size+PADDING
            permit(allowance)
            channel.send("admit "+str(sequence))
            done=channel.receive()
            if (set(done)!={"event","id","bytes","footprint_bytes"} or done["event"]!="allocated"
                or type(done["id"]) is not int or done["id"]!=sequence or type(done["bytes"]) is not int
                or not size<=done["bytes"]<=size+PADDING or type(done["footprint_bytes"]) is not int
                or not 0<done["footprint_bytes"]<=allowance):
                raise Refusal("invalid_allocation_completion")
            report["allocations"].append({"request":event,"allocated":done})
            # Keep the already-granted mapping visible until three normal,
            # stable samples; the child is blocked at its allocation ACK.
            settle()
            report["pending_request"]=None
            channel.send("continue "+str(sequence))
            continue
        if generate and kind=="native_stage":
            expected=["tokenize","batch_init","first_graph","logits"]
            name=event.get("name")
            if (set(event)!={"event","name"} or len(stages)>=len(expected) or name!=expected[len(stages)]
                or (len(stages)<3 and phase!="prefill") or (len(stages)==3 and phase!="generation")):
                raise Refusal("invalid_native_stage")
            stages.append(name)
            report["native_stages"]=stages.copy()
            if comparison and name=="first_graph":
                request_start=time.monotonic()
            channel.send("continue stage "+name)
            continue
        if (chunked or document) and phase=="prefill" and kind=="prefill_chunk":
            if (set(event)!={"event","index","tokens","compute_us"} or type(event["index"]) is not int
                or event["index"]!=len(chunks)+1 or len(chunks)>=(72 if document else 4)
                or type(event["tokens"]) is not int or not 1<=event["tokens"]<=chunk_size
                or (chunks and chunks[-1]["tokens"]!=chunk_size)
                or (probe_tokens==32 and event["tokens"]!=8)
                or type(event["compute_us"]) is not int
                or not 0<event["compute_us"]<=180_000_000 or stages!=["tokenize","batch_init","first_graph"]):
                raise Refusal("invalid_prefill_chunk")
            chunks.append(event)
            report["prefill_chunks"]=chunks.copy()
            channel.send("continue chunk "+str(len(chunks)))
            continue
        if generate and phase=="prefill" and kind=="prefill":
            if (set(event)!={"event","prompt_tokens","compute_us"} or type(event["prompt_tokens"]) is not int
                or not 1<=event["prompt_tokens"]<=(2304 if document else 32) or (one and event["prompt_tokens"]!=probe_tokens)
                or (document and event["prompt_tokens"]<1920)
                or (expected_prompt is not None and event["prompt_tokens"]!=expected_prompt)
                or (one and stages!=["tokenize","batch_init","first_graph"]) or type(event["compute_us"]) is not int
                or not 0<event["compute_us"]<=(600_000_000 if document else 180_000_000)
                or ((chunked or document) and (not chunks or sum(c["tokens"] for c in chunks)!=event["prompt_tokens"]
                    or sum(c["compute_us"] for c in chunks)!=event["compute_us"]))):
                raise Refusal("invalid_prefill")
            prefill=event
            report["generation"]={"prompt_tokens":event["prompt_tokens"],"prefill_compute_us":event["compute_us"],
                                  "tokens":tokens,"complete":False}
            report["inference_exercised"]=True
            phase="generation"
            channel.send("continue prefill")
            continue
        if one and phase=="generation" and kind=="prefill_probe_done":
            if (set(event)!={"event","token_id"} or type(event["token_id"]) is not int
                or not 0<=event["token_id"]<2**31 or stages!=["tokenize","batch_init","first_graph","logits"]):
                raise Refusal("invalid_prefill_probe")
            report["generation"].update(complete=True,stop="prefill_only",sampled_token_id=event["token_id"])
            phase="released"
            settle()
            channel.send("continue prefill_probe_done")
            continue
        if generate and not one and phase=="generation" and kind=="token":
            if (set(event)!={"event","index","token_id","compute_us"} or type(event["index"]) is not int
                or event["index"]!=len(tokens)+1 or len(tokens)>=64 or type(event["token_id"]) is not int
                or not 0<=event["token_id"]<2**31 or type(event["compute_us"]) is not int
                or not (event["compute_us"]==0 if not tokens else 0<event["compute_us"]<=180_000_000)):
                raise Refusal("invalid_generated_token")
            if comparison and not tokens:
                if request_start is None:
                    raise Refusal("missing_request_start")
                report["ttft_observed_s"]=time.monotonic()-request_start
            tokens.append({"token_id":event["token_id"],"compute_us":event["compute_us"]})
            channel.send("continue token "+str(len(tokens)))
            continue
        if generate and not one and phase=="generation" and kind=="generation_done":
            keys={"event","generated","stop","terminal_compute_us"}
            if document:
                keys.add("quality_pass")
            if (set(event)!=keys or (document and type(event["quality_pass"]) is not bool)
                or type(event["generated"]) is not int
                or event["generated"]!=len(tokens) or not tokens or event["stop"] not in ("eog","limit")
                or (event["stop"]=="limit" and len(tokens)!=64) or (event["stop"]=="eog" and len(tokens)>=64)
                or type(event["terminal_compute_us"]) is not int or not 0<=event["terminal_compute_us"]<=180_000_000
                or (event["stop"]=="limit" and event["terminal_compute_us"]!=0)):
                raise Refusal("invalid_generation_completion")
            report["generation"].update(complete=True,stop=event["stop"],terminal_compute_us=event["terminal_compute_us"])
            if document:
                report["generation"]["quality_pass"]=event["quality_pass"]
            phase="released"
            settle()
            channel.send("continue generation_done")
            continue
        if set(event)!={"event","model_bytes","context_bytes","compute_bytes","footprint_bytes"} or kind!=phase:
            raise Refusal("invalid_phase")
        parts=[event[k] for k in ("model_bytes","context_bytes","compute_bytes")]
        if (any(type(n) is not int or n<0 for n in parts) or sum(parts)>total_cap
            or type(event["footprint_bytes"]) is not int or not 0<event["footprint_bytes"]<=allowance
            or (phase=="model_loaded" and (not parts[0] or any(parts[1:])))
            or (phase=="context_ready" and (not all(parts) or parts[0]!=report["phases"]["model_loaded"]["model_bytes"]))
            or (phase=="released" and any(parts))):
            raise Refusal("invalid_phase_geometry")
        report["phases"][phase]=event
        if comparison and phase=="context_ready":
            report["load_observed_s"]=time.monotonic()-load_start
        settle()
        channel.send("continue "+phase)
        if phase=="released":
            return
        phase="context_ready" if phase=="model_loaded" else "prefill" if generate else "released"

def cleanup(child):
    if child is None:
        return True
    if child.poll() is None:
        try:
            os.killpg(child.pid,signal.SIGTERM)
            child.wait(timeout=3)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid,signal.SIGKILL)
            child.wait(timeout=5)
        except ProcessLookupError:
            child.wait(timeout=5)
    return child.poll() is not None

def trace_requested(args):
    enabled = getattr(args, "capture_public_trace", False)
    if enabled and (getattr(args, "command", None) != "guarded-infer"
                    or getattr(args, "comparison", None) is not None
                    or getattr(args, "profile", "serial-1g") not in ("serial-1g", "pipeline-2w")
                    or getattr(args, "memory_policy", "strict") not in ("strict", "reclaim-aware")
                    or getattr(args, "prefill_strategy", "native") != "native"
                    or getattr(args, "require_single_runner", False) is not True):
        raise Refusal("invalid_public_trace_profile")
    return enabled


def run(args):
    capture_trace = trace_requested(args)
    trace_path = None
    one=getattr(args,"command","guarded-load")=="guarded-prefill"
    generate=one or getattr(args,"command","guarded-load")=="guarded-infer"
    probe_tokens=getattr(args,"prompt_tokens",1) if one else None
    strategy=getattr(args,"prefill_strategy","native")
    chunked=strategy=="chunked"
    profile=getattr(args,"profile","serial-1g")
    comparison=getattr(args,"comparison",None)
    policy=getattr(args,"memory_policy","strict")
    guarded_streaming=getattr(args,"guarded_streaming_artifact",False)
    reclaim_comparison=(policy=="reclaim-aware" and guarded_streaming is True
                        and getattr(args,"require_single_runner",False) is True
                        and profile in ("pipeline-2w","pipeline-batched-2w"))
    if comparison is not None and (comparison not in ("smoke","document") or not generate or one
            or strategy!="native" or (policy!="strict" and not reclaim_comparison) or profile not in ("official-lazy","serial-1g","pipeline-2w","pipeline-batched-2w")):
        raise Refusal("invalid_comparison_profile")
    official=comparison is not None and profile=="official-lazy"
    if guarded_streaming and (comparison is None or official or getattr(args,"require_single_runner",False) is not True):
        raise Refusal("invalid_guarded_streaming_comparison")
    config=profile_config("serial-1g" if official else profile)
    if official:
        config.update(expert_cache_mib=0,file_only_moe=False,file_only_ple=False)
    if comparison=="document":
        config["ctx"]=4096
    local_campaign=getattr(args,"local_campaign",False)
    if local_campaign is not False and (local_campaign is not True or os.environ.get("GITHUB_ACTIONS")
            or getattr(args,"require_single_runner",False) or comparison is not None
            or not generate or one or strategy!="native" or policy!="reclaim-sweep" or capture_trace):
        raise Refusal("invalid_local_campaign_scope")
    worker_count=1 if getattr(args,"require_single_runner",False) else 0 if comparison or local_campaign else None
    sweep=policy=="reclaim-sweep"
    reclaim_aware=policy in ("reclaim-aware","reclaim-sweep")
    if policy not in ("strict","reclaim-aware","reclaim-sweep") or (reclaim_aware and not generate) or (config["expert_cache_mib"]>2048 and not sweep) or (profile in PREFILL_MODES and (not one or probe_tokens!=32 or strategy!="native" or not sweep)):
        raise Refusal("invalid_memory_policy")
    if profile=="pipeline-predictive-2w" and (not generate or one or strategy!="native" or comparison is not None):
        raise Refusal("invalid_predictive_profile")
    if not generate and profile!="serial-1g":
        raise Refusal("profile_requires_inference")
    if strategy not in ("native","chunked","boundary-outputs") or (chunked and (not generate or (one and probe_tokens!=32))) or (strategy=="boundary-outputs" and (not one or probe_tokens!=32)):
        raise Refusal("invalid_chunked_probe")
    if one and (type(probe_tokens) is not int or probe_tokens not in (1,4,8,32)):
        raise Refusal("invalid_prefill_probe_size")
    report={"schema":"inference-efficiency-run/v1","run_id":uuid.uuid4().hex,
            "created_at":dt.datetime.now(dt.timezone.utc).isoformat(),"campaign":"qwen4-35b-a3b",
            "variant":profile,"runtime":"upstream llama.cpp with guard hooks" if official else "patched llama.cpp",
            "workload":"document-chat-json" if comparison=="document" else f"prefill-{probe_tokens}" if one else "raw-greedy-64" if generate else "load-only",
            "scope":"guarded_prefill_probe" if one else "guarded_inference" if generate else "guarded_actual_load","status":"blocked",
            "identity_verified":False,"comparable":False,"inference_exercised":False,
            "serving_authorized":False,"metrics":{},"timeline":[],"allocations":[],"phases":{},
            "cleanup_complete":False,"pending_request":None,
            "requested_prompt_tokens":probe_tokens,"prefill_strategy":strategy,"effective_config":config,"experiment_profile":profile,"memory_policy":policy}
    child=None
    baseline=previous=None
    allowance=METADATA
    start=time.monotonic()
    epoch=None
    recovery=MappingRecovery()
    reclaim=ReclaimMonitor(sweep=sweep)
    report["preflight_memory"]={"before_hash":[],"after_hash":[]}
    campaign_reference=getattr(args,"campaign_reference",None)
    bundle_session=getattr(args,"bundle_session",None)
    def campaign_guard(row):
        if campaign_reference is not None:
            guard(row,campaign_reference,campaign_reference,reclaim_aware=True,sweep=True,campaign=True)
    def idle_sample():
        row=host.sample()
        if worker_count is not None:
            row["runner_workers"]=host.runner_workers()
        return row
    def checked_idle_sample():
        row=idle_sample()
        if worker_count is not None and row["runner_workers"]!=worker_count:
            report["runner_refusal"]={"observed_workers":row["runner_workers"],"expected_workers":worker_count}
            raise Refusal("shared_runner_busy_or_unavailable")
        campaign_guard(row)
        return row
    def permit(n):
        nonlocal allowance
        allowance=n
    def observe(*,pending=0):
        nonlocal previous,epoch
        if trace_path is not None and trace_path.exists() and trace_path.stat().st_size > 4*MIB:
            raise Refusal("public_trace_size_cap")
        elapsed_limit,sample_limit=(600,4096) if comparison=="document" else (180,2048)
        if time.monotonic()-start>elapsed_limit or len(report["timeline"])>=sample_limit:
            raise Refusal("total_timeout_or_sample_cap")
        row=idle_sample()
        proc=host.process(child.pid) if child is not None and child.poll() is None else {}
        cache_buffer=not sweep and eligible_cache_buffer(report,pending,reclaim_aware)
        entry={"elapsed_s":time.monotonic()-start,**row,**{k:v for k,v in proc.items() if k!="epoch"}}
        if pending:
            entry.update(pending_bytes=pending,headroom_required_bytes=headroom_required(pending,cache_buffer=cache_buffer,sweep=sweep),headroom_policy="sweep-2g-plus-pending" if sweep else "cache-buffer-2g" if cache_buffer else "standard")
        report["timeline"].append(entry)
        if worker_count is not None and row["runner_workers"]!=worker_count:
            raise Refusal("shared_runner_busy_or_unavailable")
        campaign_guard(row)
        mapping=child is not None and pending==0 and (report.get("pending_request") or {}).get("kind")=="mapping"
        guard(row,baseline,previous,pending=pending,allow_mapping_warning=mapping,reclaim_aware=reclaim_aware,cache_buffer=cache_buffer,sweep=sweep)
        if reclaim_aware:
            reclaim.check(row,time.monotonic())
        else:
            recovery.check(row,previous,time.monotonic(),mapping=mapping)
        previous=row
        if child is not None and child.poll() is None:
            if not proc or (epoch is not None and proc["epoch"]!=epoch):
                raise Refusal("process_counters_unavailable_or_changed")
            epoch=proc["epoch"]
            if proc["footprint_bytes"]>allowance:
                raise Refusal("footprint_allowance_exceeded")
        return row
    def settle(*,pending=0):
        rows=[]
        mapping=(report.get("pending_request") or {}).get("kind")=="mapping"
        for i in range(14 if mapping or reclaim_aware else 6):
            if i:
                time.sleep(.5 if sweep else 1)
            rows.append(observe(pending=pending))
            if stable(rows,reclaim_aware=reclaim_aware):
                return rows[-1]
            if i>=5 and not any(r.get("native_pressure")==2 for r in rows) and recovery.started is None:
                break
        raise Refusal("memory_not_settled")
    lock=None
    try:
        if platform.system()!="Darwin" or platform.machine()!="arm64":
            raise Refusal("apple_silicon_required")
        lock=open(Path.home()/".inference-efficiency-lab.lock","a")
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            raise Refusal("lab_already_running")
        if worker_count is not None and host.runner_workers()!=worker_count:
            raise Refusal("shared_runner_busy_or_unavailable")
        kind=("official" if official else "streaming") if comparison and not guarded_streaming else None
        binary=artifact(args.candidate_dir,args.expected_source,args.expected_tree,args.expected_binary_sha256,
                        generate=generate,comparison_kind=kind)
        model=Path(args.first_shard).expanduser()
        # Do not hash on an unqualified host; stable warning is admissible
        # only in the explicit reclaim-aware experiment.
        # These samples are separate from timed inference and native allocations.
        pre_hash=idle_preflight(report["preflight_memory"]["before_hash"],checked_idle_sample,reclaim_aware=reclaim_aware,sweep=sweep)
        if bundle_session is not None:
            if not (sweep or comparison or capture_trace) or not isinstance(bundle_session,vi.BundleSession):
                raise Refusal("invalid_bundle_session")
            model_stamps,verification=bundle_session.verify(model)
        else:
            model_stamps=vi.bundle_stamps(model)
            vi.verify_bundle(model)
            verification="full_rehash"
        if model_stamps!=vi.bundle_stamps(model):
            raise Refusal("bundle_changed")
        report["bundle_verification"]=verification
        binary_stamp=vi.stamp(binary.stat())
        if vi.digest_file(binary)[0]!=args.expected_binary_sha256:
            raise Refusal("loader_binary_changed")
        report["identity_verified"]=True
        report["identity"]={"model_manifest_sha256":vi.MANIFEST,"binary_sha256":args.expected_binary_sha256,
                            "source":args.expected_source,"tree":args.expected_tree}
        if comparison:
            report["identity"].update(artifact_kind="guarded_streaming" if guarded_streaming else kind,
                                      tree_scope="repository_tree" if guarded_streaming else "native_subtree")
        post_hash=idle_preflight(report["preflight_memory"]["after_hash"],checked_idle_sample,reference=pre_hash,reclaim_aware=reclaim_aware,sweep=sweep)
        start=time.monotonic()
        baseline=previous=post_hash
        report["memory_before"]=baseline
        guard(baseline,baseline,baseline,pending=METADATA,reclaim_aware=reclaim_aware,sweep=sweep)
        settle()
        # Retain original baseline; refuse a changing/paging preflight.
        for k in ("pageouts_bytes","swapouts_bytes","swap_bytes"):
            if max(r[k] for r in report["timeline"])-baseline[k]>4*MIB:
                raise Refusal("preexisting_paging")
        if model_stamps!=vi.bundle_stamps(model):
            raise Refusal("bundle_changed")
        if vi.stamp(binary.stat())!=binary_stamp:
            raise Refusal("loader_binary_changed")
        guard(previous,baseline,previous,pending=METADATA,reclaim_aware=reclaim_aware,sweep=sweep)
        with tempfile.TemporaryDirectory(prefix="inference-lab-") as tmp:
            env={"PATH":"/usr/bin:/bin:/usr/sbin:/sbin","HOME":tmp,"TMPDIR":tmp,"LC_ALL":"C","LAB_QWEN_PROFILE":profile}
            if capture_trace:
                trace_path = Path(tmp) / "public-fixture.mct"
                env["LLAMA_MOE_CACHE_TRACE"] = str(trace_path)
            command=[str(binary),str(model)]
            if comparison=="document":
                command.append("--compare-document")
            elif one:
                command.append("--prefill-32-chunked" if chunked else "--prefill-32-boundary-outputs" if strategy=="boundary-outputs" else "--prefill-one" if probe_tokens==1 else f"--prefill-{probe_tokens}")
            elif generate:
                command.append("--infer-64-chunked" if chunked else "--infer-64")
            child=subprocess.Popen(command,cwd=tmp,env=env,stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE,stderr=subprocess.PIPE,bufsize=0,start_new_session=True)
            diag=NativeDiagnostics(child.stderr)
            try:
                protocol(Channel(child,observe),report,observe,permit,settle,generate=generate,probe_tokens=probe_tokens,chunked=chunked,before_grant=(lambda size:qualify_grant(size,observe,settle,reclaim)) if reclaim_aware else None,single_cap=config["single_cap_bytes"],total_cap=config["payload_cap_bytes"],comparison=comparison)
                if child.wait(timeout=5)!=0:
                    raise Refusal("loader_exit_failure")
                if model_stamps!=vi.bundle_stamps(model):
                    raise Refusal("bundle_changed")
                report.update(status="observed",reason="prefill_probe_complete" if one else "bounded_inference_complete" if generate else "load_only_no_inference")
            finally:
                # On native EOF, allow the child a bounded interval to publish its actual exit.
                if child.poll() is None and sys.exc_info()[0] is Refusal and str(sys.exc_info()[1])=="unexpected_eof":
                    try:
                        child.wait(timeout=1)
                    except subprocess.TimeoutExpired:
                        pass
                rc=child.poll()
                try:
                    report["cleanup_complete"]=cleanup(child)
                finally:
                    report["native_exit"]={"before_cleanup":rc,"after_cleanup":child.poll(),
                                           "supervisor_terminated":rc is None,
                                           "signal":-rc if type(rc) is int and rc<0 else None}
                    report["native_diagnostics"]=diag.result()
                    child.stdin.close()
                    child.stdout.close()
                    child.stderr.close()
            if capture_trace and report["status"] == "observed" and report["cleanup_complete"]:
                from native_trace import summarize_public_trace
                # Child is stopped. No raw routes leave this private temporary directory.
                report["status"] = "blocked"
                try:
                    report["public_trace"] = summarize_public_trace(trace_path)
                except (OSError, ValueError, TypeError):
                    raise Refusal("public_trace_missing_or_invalid")
                report.update(status="observed", reason="bounded_inference_complete")
    except Refusal as exc:
        report["reason"]=str(exc)
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        report.update(status="blocked",reason="input_or_supervisor_failure")
    finally:
        report["headroom_observation"]={"sweep_floor_bytes":SWEEP_FLOOR if sweep else None,"cache_buffer_policy":"3g-plus-pending-v1","cache_buffer_samples":sum(r.get("headroom_policy")=="cache-buffer-2g" for r in report["timeline"]),"standard_floor_bytes":FLOOR,"cache_buffer_floor_bytes":CACHE_BUFFER_FLOOR}
        report["reclaim_observation"]={"warning_samples":reclaim.warning_samples,"warning_grants":reclaim.warning_grants,"paging_window_seconds":reclaim.window_seconds,"paging_window_bytes":reclaim.window_bytes,"trial_paging_cap_bytes":SWEEP_TRIAL_PAGING if sweep else 128*MIB,"campaign_paging_cap_bytes":SWEEP_CAMPAIGN_PAGING if sweep else None}
        report["mapping_warning_recovery"]={"warning_samples":recovery.samples,"recovered_transitions":recovery.recovered,"recovered_seconds":recovery.spent,"unresolved":recovery.started is not None,"max_warning_seconds":WARNING_SECONDS}
        if child is None:
            report["cleanup_complete"]=True
        if baseline is None:
            # Refusals before native start must not claim zero observed memory
            # growth or hide the prehash / posthash samples.
            report["metrics"]={"allocated_bytes":0,"peak_footprint_bytes":None,"swap_delta_bytes":None,
                               "sampled_process_read_bytes":None,"peak_swap_growth_bytes":None}
        if baseline:
            after=idle_sample()
            if worker_count is not None and after["runner_workers"]!=worker_count and report["status"]=="observed":
                report.update(status="blocked",reason="shared_runner_busy_or_unavailable")
            report["memory_after"]=after
            try:
                campaign_guard(after)
                guard(after,baseline,previous,reclaim_aware=reclaim_aware,sweep=sweep)
                if reclaim_aware:
                    reclaim.check(after,time.monotonic())
            except Refusal:
                if report["status"]=="observed":
                    report.update(status="blocked",reason="post_cleanup_guard")
            rows=report["timeline"]
            report["metrics"]={"peak_footprint_bytes":max((r["footprint_bytes"] for r in rows if "footprint_bytes" in r),default=None),
                "swap_delta_bytes":after["swap_bytes"]-baseline["swap_bytes"] if type(after.get("swap_bytes")) is int and type(baseline.get("swap_bytes")) is int else None,
                "allocated_bytes":sum(r["allocated"]["bytes"] for r in report["allocations"])}
        if baseline:
            io=report.get("native_diagnostics",{}).get("cache_io")
            rows=report["timeline"]
            reads=[r["process_read_bytes"] for r in rows if type(r.get("process_read_bytes")) is int]
            report["metrics"]["sampled_process_read_bytes"]=max(reads) if reads else None
            report["metrics"]["peak_swap_growth_bytes"]=max((r["swap_bytes"]-baseline["swap_bytes"] for r in rows if type(r.get("swap_bytes")) is int),default=None) if type(baseline.get("swap_bytes")) is int else None
            if io:
                report["metrics"].update(expert_logical_read_bytes=io["logical_bytes"],expert_read_ranges=io["read_ranges"],cache_hit_rate=io.get("cache_hit_rate"),staging_bytes=io["staging_bytes"],cumulative_read_us=io["cumulative_read_us"],upload_us=io["upload_us"])
            geometry=(report.get("native_diagnostics") or {}).get("context_ubatch")
            if geometry:
                config["actual_ubatch"]=geometry["actual"]
            if io and "predictive_prefetch" in io:
                report["metrics"]["predictive_prefetch"]=io["predictive_prefetch"]
            if io and "upload_chunks" in io:
                report["metrics"].update(upload_chunks=io["upload_chunks"],upload_fences=io["upload_fences"])
            io_matches=official or (io and io["pipeline"]==int(config["io_pipeline"]) and io["workers"]==config["io_workers"]
                                    and io.get("batched_upload",False)==config["batched_upload"]
                                    and (not config["batched_upload"] or io.get("upload_fences",0)>0)
                                    and bool(io.get("predictive_prefetch"))==config["predictive_lookahead"])
            if generate and report["status"]=="observed" and (not io_matches or not geometry or geometry["requested"]!=config["ubatch"] or not 1<=geometry["actual"]<=config["ubatch"] or (not config["adaptive_prefill"] and geometry["actual"]!=8)):
                report.update(status="blocked",reason="cache_io_evidence_missing_or_mismatch")
        if "generation" in report:
            gen=report["generation"]
            steps=[t["compute_us"] for t in gen["tokens"][1:]]
            report["metrics"].update(prompt_tokens=gen["prompt_tokens"],completion_tokens=len(gen["tokens"]),
                prefill_tps=gen["prompt_tokens"]*1_000_000/gen["prefill_compute_us"],
                decode_tps=len(steps)*1_000_000/sum(steps) if steps else None,
                decode_steps=len(steps),timing_scope="synchronized_native_compute_including_inline_guard_waits",
                ttft_s=report.get("ttft_observed_s"))
        if comparison and "load_observed_s" in report:
            report["metrics"]["load_s"]=report["load_observed_s"]
        if not report["cleanup_complete"]:
            report.update(status="blocked",reason="cleanup_not_confirmed")
        if lock:
            lock.close()
    return report
