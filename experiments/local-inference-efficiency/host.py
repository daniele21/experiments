"""Read-only Mac counters; unified memory is never counted twice."""
import ctypes as C
import platform
import re
import subprocess

MIB=1024**2

class Swap(C.Structure):
    _fields_=[("total",C.c_uint64),("available",C.c_uint64),("used",C.c_uint64),
              ("page_size",C.c_uint32),("encrypted",C.c_int32)]

class Rusage(C.Structure):
    _fields_=[("uuid",C.c_uint8*16)]+[(n,C.c_uint64) for n in (
        "user_time","system_time","pkg_idle_wkups","interrupt_wkups","pageins","wired_size",
        "resident_size","phys_footprint","proc_start_abstime","proc_exit_abstime",
        "child_user_time","child_system_time","child_pkg_idle_wkups","child_interrupt_wkups",
        "child_pageins","child_elapsed_abstime","diskio_bytesread","diskio_byteswritten")]

def sysctl_native(key, value):
    try:
        call=C.CDLL(None,use_errno=True).sysctlbyname
        call.argtypes=[C.c_char_p,C.c_void_p,C.POINTER(C.c_size_t),C.c_void_p,C.c_size_t]
        call.restype=C.c_int
        size=C.c_size_t(C.sizeof(value))
        if call(key.encode(),C.byref(value),C.byref(size),None,0)==0 and size.value==C.sizeof(value):
            return value
    except (OSError,AttributeError,ValueError,C.ArgumentError):
        pass
    return None

def parse_vm(raw):
    match=re.search(r"page size of\s+(\d+)\s+bytes",raw)
    if not match or int(match[1])<=0:
        return {}
    size=int(match[1])
    counts={m[1].strip():int(m[2])*size for m in re.finditer(r"^([^:\n]+):\s*(\d+)\.?\s*$",raw,re.M)}
    keys=("Pages free","Pages inactive","Pages speculative")
    return {"available_estimate_bytes":sum(counts[k] for k in keys) if all(k in counts for k in keys) else None,
            "compressor_bytes":counts.get("Pages occupied by compressor"),
            "pageouts_bytes":counts.get("Pageouts"),"swapouts_bytes":counts.get("Swapouts")}

def sample():
    if platform.system()!="Darwin" or platform.machine()!="arm64":
        return {}
    try:
        raw=subprocess.check_output(["/usr/bin/vm_stat"],text=True,timeout=2)
        result=parse_vm(raw)
    except (OSError,subprocess.SubprocessError):
        return {}
    pressure=sysctl_native("kern.memorystatus_vm_pressure_level",C.c_uint32())
    swap=sysctl_native("vm.swapusage",Swap())
    total=sysctl_native("hw.memsize",C.c_uint64())
    return result|{"native_pressure":pressure.value if pressure and pressure.value in (1,2,4) else None,
                   "swap_bytes":swap.used if swap and swap.used<=swap.total else None,
                   "total_bytes":total.value if total else None}

def process(pid):
    if platform.system()!="Darwin":
        return {}
    try:
        call=C.CDLL("/usr/lib/libproc.dylib",use_errno=True).proc_pid_rusage
        call.argtypes=[C.c_int,C.c_int,C.c_void_p]
        call.restype=C.c_int
        data=Rusage()
        if call(pid,2,C.byref(data))==0 and data.proc_start_abstime and data.phys_footprint:
            return {"footprint_bytes":data.phys_footprint,"rss_bytes":data.resident_size,
                    "pageins":data.pageins,"process_read_bytes":data.diskio_bytesread,
                    "process_write_bytes":data.diskio_byteswritten,"epoch":data.proc_start_abstime}
    except (OSError,AttributeError,ValueError,C.ArgumentError):
        pass
    return {}


def runner_workers():
    """Only for central CI; count workers, never expose process names or paths."""
    try:
        raw=subprocess.check_output(["/bin/ps","-axo","comm="],text=True,timeout=2)
        return sum(line.strip().rsplit("/",1)[-1]=="Runner.Worker" for line in raw.splitlines())
    except (OSError,subprocess.SubprocessError):
        return None
