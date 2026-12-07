"""Read-only, path-free evidence for exact local model and candidate inputs.

The ordered manifest format is the public gguf-numbered-shards-v1 contract.
Rehashing is explicit and can affect OS page cache; never part of timed inference.
"""
import hashlib
import json
from pathlib import Path
import re
import stat

UPSTREAM = "1579b02545274244eb159d204218d8dfab37baf0"
SHARD_NAMES = tuple(f"Qwen4-35B-A3B-UD-Q4_K_M-{i:05d}-of-00002.gguf" for i in (1,2))
SHARD_SIZES = (23664328800,11520258240)
MANIFEST = "ec0f689348a300bad004fb50feccb67914a5ca1263111c33d544a2f2d82e250c"

def stamp(info):
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("regular file required")
    return info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_ctime_ns

def digest_file(path, expected_size=None, *, avoid_cache=False):
    if path.is_symlink():
        raise ValueError("symlink not accepted")
    before=stamp(path.stat())
    if expected_size is not None and before[2]!=expected_size:
        raise ValueError("unexpected file size")
    h=hashlib.sha256()
    with path.open("rb") as stream:
        import os
        if avoid_cache:
            import fcntl
            # Ask Darwin not to populate its file cache with this full
            # verification read. This does not evict already cached pages.
            fcntl.fcntl(stream.fileno(), fcntl.F_NOCACHE, 1)
        if stamp(os.fstat(stream.fileno()))!=before:
            raise ValueError("file changed before hash")
        for chunk in iter(lambda:stream.read(1024*1024),b""):
            h.update(chunk)
        if stamp(os.fstat(stream.fileno()))!=before:
            raise ValueError("file changed during hash")
    if stamp(path.stat())!=before:
        raise ValueError("file changed after hash")
    return h.hexdigest(),before

def manifest_digest(files):
    payload={"schema":"gguf-numbered-shards-v1","files":files}
    return hashlib.sha256(json.dumps(payload,sort_keys=True,separators=(",",":")).encode()).hexdigest()

def bundle_stamps(first_shard):
    first=Path(first_shard).expanduser()
    if first.name!=SHARD_NAMES[0]:
        raise ValueError("expected first numbered Qwen4 shard")
    paths=[first.parent/name for name in SHARD_NAMES]
    if any(path.is_symlink() for path in paths):
        raise ValueError("symlink not accepted")
    return [stamp(path.stat()) for path in paths]

class BundleSession:
    """Process-local verified bundle; no persisted receipt or path-only trust."""
    def __init__(self, *, avoid_cache=False):
        self.path=None
        self.stamps=None
        self.avoid_cache=avoid_cache
    def verify(self,first_shard):
        first=Path(first_shard).expanduser()
        stamps=bundle_stamps(first)
        if self.stamps is None:
            if self.avoid_cache:
                verify_bundle(first, avoid_cache=True)
            else:
                verify_bundle(first)
            if bundle_stamps(first)!=stamps:
                raise ValueError("bundle changed during verification")
            self.path=first
            self.stamps=tuple(stamps)
            return stamps,"full_rehash_nocache_requested" if self.avoid_cache else "full_rehash"
        if first!=self.path or tuple(stamps)!=self.stamps:
            raise ValueError("verified campaign bundle changed")
        return stamps,"campaign_verified_unchanged"

def verify_bundle(first_shard, *, avoid_cache=False):
    first=Path(first_shard).expanduser()
    if first.name!=SHARD_NAMES[0]:
        raise ValueError("expected first numbered Qwen4 shard")
    paths=[first.parent/name for name in SHARD_NAMES]
    before=[stamp(path.stat()) for path in paths]
    if tuple(s[2] for s in before)!=SHARD_SIZES:
        raise ValueError("unexpected shard sizes")
    files=[]
    for path,size,old in zip(paths,SHARD_SIZES,before):
        digest,actual=digest_file(path,size,avoid_cache=avoid_cache)
        if actual!=old:
            raise ValueError("bundle changed during verification")
        files.append({"sha256":digest,"size_bytes":size})
    if [stamp(path.stat()) for path in paths]!=before:
        raise ValueError("bundle changed during verification")
    digest=manifest_digest(files)
    if digest!=MANIFEST:
        raise ValueError("model manifest mismatch")
    return {"schema":"inference-efficiency-bundle-verification/v1","manifest_sha256":digest,
            "shard_count":2,"size_bytes":sum(SHARD_SIZES),"verification":"verified_at_read",
            "load_authorized":False}

def ishex(value,size):
    return isinstance(value,str) and re.fullmatch(r"[a-f0-9]{%d}"%size,value) is not None

def verify_candidate(directory,source,tree):
    root=Path(directory).expanduser()
    receipt=root/"candidate-identity.json"
    if receipt.is_symlink() or receipt.stat().st_size>16384:
        raise ValueError("invalid candidate receipt")
    data=json.loads(receipt.read_text())
    if (not isinstance(data,dict) or not ishex(source,40) or not ishex(tree,40)
        or data.get("schema")!="experiments-qwen4-experimental-build-v1"
        or data.get("experiments_checkout_commit")!=source or data.get("experiments_checkout_tree")!=tree
        or data.get("upstream_commit")!=UPSTREAM
        or not ishex(data.get("patched_source_commit"),40) or data["patched_source_commit"]==UPSTREAM
        or not ishex(data.get("patched_source_tree"),40)
        or data.get("backend") not in ("cpu","metal")
        or any(data.get(k) is not False for k in ("official_release","model_inference_exercised","device_memory_safety_claim"))):
        raise ValueError("candidate identity mismatch")
    for name,key in (("llama-server-qwen4-experimental","binary_sha256"),
                     ("korgis-qwen4-device-smoke","device_smoke_sha256"),
                     ("korgis-qwen4-candidate-fit","candidate_fit_sha256")):
        if not ishex(data.get(key),64) or digest_file(root/"bin"/name)[0]!=data[key]:
            raise ValueError("candidate binary digest mismatch")
    return {k:data[k] for k in ("schema","backend","upstream_commit","patched_source_commit",
                "patched_source_tree","experiments_checkout_commit","experiments_checkout_tree",
                "binary_sha256","device_smoke_sha256","candidate_fit_sha256")}|{"load_authorized":False}
