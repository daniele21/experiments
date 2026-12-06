"""Independent actual-load diagnostic. No inference or serving authorization."""
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import platform
import selectors
import signal
import subprocess
import tempfile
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
KEYS=("available_estimate_bytes","compressor_bytes","pageouts_bytes","swapouts_bytes","swap_bytes","total_bytes")

class Refusal(ValueError):
    pass

def guard(current,baseline,previous,*,pending=0):
    if any(type(r.get(k)) is not int or r[k]<0 for r in (current,baseline,previous) for k in KEYS):
        raise Refusal("host_counters_unavailable")
    if current.get("native_pressure")!=1:
        raise Refusal("native_pressure_not_normal")
    if current["total_bytes"]!=baseline["total_bytes"] or current["available_estimate_bytes"]>current["total_bytes"]:
        raise Refusal("host_geometry_invalid")
    if current["available_estimate_bytes"]<FLOOR+(3*pending+1)//2:
        raise Refusal("host_headroom")
    for k in ("pageouts_bytes","swapouts_bytes"):
        if current[k]<previous[k] or current[k]-baseline[k]>128*MIB:
            raise Refusal("paging_growth_or_reset")
    if current["swap_bytes"]-baseline["swap_bytes"]>128*MIB:
        raise Refusal("swap_growth")

def stable(rows):
    if len(rows)<3:
        return False
    tail=rows[-3:]
    first=tail[0]
    return (max(r["compressor_bytes"] for r in tail)-first["compressor_bytes"]<=64*MIB
            and first["available_estimate_bytes"]-min(r["available_estimate_bytes"] for r in tail)<=128*MIB
            and all(max(r[k] for r in tail)-first[k]<=MIB for k in ("swap_bytes","pageouts_bytes","swapouts_bytes")))

def artifact(directory,source,tree,sha):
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
    if json.loads(receipt.read_text())!=expected or vi.digest_file(binary)[0]!=sha:
        raise Refusal("loader_identity_mismatch")
    return binary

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

def protocol(channel,report,observe,permit,settle):
    sequence=0
    requested=0
    allowance=METADATA
    phase="model_loaded"
    channel.send("begin")
    settle()
    while True:
        event=channel.receive()
        kind=event.get("event")
        if kind=="native_refusal":
            raise Refusal("native_allocation_cap")
        if kind=="request":
            size=event.get("bytes")
            if (phase=="released" or set(event)!={"event","id","kind","bytes"}
                or type(event["id"]) is not int or event["id"]!=sequence+1
                or event["kind"] not in ("buffer","mapping") or type(size) is not int
                or not 0<size<=SINGLE or requested+size>TOTAL or sequence>=512):
                raise Refusal("invalid_allocation_request")
            report["pending_request"]=event
            observe(pending=size+PADDING)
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
            report["pending_request"]=None
            settle()
            channel.send("continue "+str(sequence))
            continue
        if set(event)!={"event","model_bytes","context_bytes","compute_bytes","footprint_bytes"} or kind!=phase:
            raise Refusal("invalid_phase")
        parts=[event[k] for k in ("model_bytes","context_bytes","compute_bytes")]
        if (any(type(n) is not int or n<0 for n in parts) or sum(parts)>TOTAL
            or type(event["footprint_bytes"]) is not int or not 0<event["footprint_bytes"]<=allowance
            or (phase=="model_loaded" and (not parts[0] or any(parts[1:])))
            or (phase=="context_ready" and (not all(parts) or parts[0]!=report["phases"]["model_loaded"]["model_bytes"]))
            or (phase=="released" and any(parts))):
            raise Refusal("invalid_phase_geometry")
        report["phases"][phase]=event
        settle()
        channel.send("continue "+phase)
        if phase=="released":
            return
        phase="context_ready" if phase=="model_loaded" else "released"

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

def run(args):
    report={"schema":"inference-efficiency-run/v1","run_id":uuid.uuid4().hex,
            "created_at":dt.datetime.now(dt.timezone.utc).isoformat(),"campaign":"qwen4-35b-a3b",
            "variant":"explicit-streaming-1g","runtime":"patched llama.cpp",
            "workload":"load-only","scope":"guarded_actual_load","status":"blocked",
            "identity_verified":False,"comparable":False,"inference_exercised":False,
            "serving_authorized":False,"metrics":{},"timeline":[],"allocations":[],"phases":{},
            "cleanup_complete":False,"pending_request":None}
    child=None
    baseline=previous=None
    allowance=METADATA
    start=time.monotonic()
    epoch=None
    def permit(n):
        nonlocal allowance
        allowance=n
    def observe(*,pending=0):
        nonlocal previous,epoch
        if time.monotonic()-start>180 or len(report["timeline"])>=2048:
            raise Refusal("total_timeout_or_sample_cap")
        row=host.sample()
        if getattr(args,"require_single_runner",False):
            row["runner_workers"]=host.runner_workers()
        proc=host.process(child.pid) if child is not None and child.poll() is None else {}
        entry={"elapsed_s":time.monotonic()-start,**row,**{k:v for k,v in proc.items() if k!="epoch"}}
        report["timeline"].append(entry)
        if getattr(args,"require_single_runner",False) and row["runner_workers"]!=1:
            raise Refusal("shared_runner_busy_or_unavailable")
        guard(row,baseline,previous,pending=pending)
        previous=row
        if child is not None and child.poll() is None:
            if not proc or (epoch is not None and proc["epoch"]!=epoch):
                raise Refusal("process_counters_unavailable_or_changed")
            epoch=proc["epoch"]
            if proc["footprint_bytes"]>allowance:
                raise Refusal("footprint_allowance_exceeded")
        return row
    def settle():
        rows=[]
        for i in range(6):
            if i:
                time.sleep(1)
            rows.append(observe())
            if stable(rows):
                return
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
        if getattr(args,"require_single_runner",False) and host.runner_workers()!=1:
            raise Refusal("shared_runner_busy_or_unavailable")
        binary=artifact(args.candidate_dir,args.expected_source,args.expected_tree,args.expected_binary_sha256)
        model=Path(args.first_shard).expanduser().resolve()
        # Explicit rehash; the observation baseline begins only after verification.
        model_stamps=[vi.stamp((model.parent/n).stat()) for n in vi.SHARD_NAMES]
        vi.verify_bundle(model)
        if model_stamps!=[vi.stamp((model.parent/n).stat()) for n in vi.SHARD_NAMES]:
            raise Refusal("bundle_changed")
        binary_stamp=vi.stamp(binary.stat())
        if vi.digest_file(binary)[0]!=args.expected_binary_sha256:
            raise Refusal("loader_binary_changed")
        report["identity_verified"]=True
        report["identity"]={"model_manifest_sha256":vi.MANIFEST,"binary_sha256":args.expected_binary_sha256,
                            "source":args.expected_source,"tree":args.expected_tree}
        start=time.monotonic()
        baseline=previous=host.sample()
        report["memory_before"]=baseline
        guard(baseline,baseline,baseline,pending=METADATA)
        settle()
        # Retain original baseline; refuse a changing/paging preflight.
        for k in ("pageouts_bytes","swapouts_bytes","swap_bytes"):
            if max(r[k] for r in report["timeline"])-baseline[k]>4*MIB:
                raise Refusal("preexisting_paging")
        if model_stamps!=[vi.stamp((model.parent/n).stat()) for n in vi.SHARD_NAMES]:
            raise Refusal("bundle_changed")
        if vi.stamp(binary.stat())!=binary_stamp:
            raise Refusal("loader_binary_changed")
        with tempfile.TemporaryDirectory(prefix="inference-lab-") as tmp:
            env={"PATH":"/usr/bin:/bin:/usr/sbin:/sbin","HOME":tmp,"TMPDIR":tmp,"LC_ALL":"C"}
            child=subprocess.Popen([str(binary),str(model)],cwd=tmp,env=env,stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,bufsize=0,start_new_session=True)
            try:
                protocol(Channel(child,observe),report,observe,permit,settle)
                if child.wait(timeout=5)!=0:
                    raise Refusal("loader_exit_failure")
                if model_stamps!=[vi.stamp((model.parent/n).stat()) for n in vi.SHARD_NAMES]:
                    raise Refusal("bundle_changed")
                report.update(status="observed",reason="load_only_no_inference")
            finally:
                try:
                    report["cleanup_complete"]=cleanup(child)
                finally:
                    child.stdin.close()
                    child.stdout.close()
    except Refusal as exc:
        report["reason"]=str(exc)
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        report.update(status="blocked",reason="input_or_supervisor_failure")
    finally:
        if child is None:
            report["cleanup_complete"]=True
        if baseline:
            after=host.sample()
            if getattr(args,"require_single_runner",False):
                after["runner_workers"]=host.runner_workers()
                if after["runner_workers"]!=1 and report["status"]=="observed":
                    report.update(status="blocked",reason="shared_runner_busy_or_unavailable")
            report["memory_after"]=after
            try:
                guard(after,baseline,previous)
            except Refusal:
                if report["status"]=="observed":
                    report.update(status="blocked",reason="post_cleanup_guard")
            rows=report["timeline"]
            report["metrics"]={"peak_footprint_bytes":max((r["footprint_bytes"] for r in rows if "footprint_bytes" in r),default=None),
                "swap_delta_bytes":after["swap_bytes"]-baseline["swap_bytes"] if type(after.get("swap_bytes")) is int and type(baseline.get("swap_bytes")) is int else None,
                "allocated_bytes":sum(r["allocated"]["bytes"] for r in report["allocations"])}
        if not report["cleanup_complete"]:
            report.update(status="blocked",reason="cleanup_not_confirmed")
        if lock:
            lock.close()
    return report
