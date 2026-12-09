"""Convert upstream MCT1 to local replay JSONL; standard prefill only.

Input must be a complete, local, explicitly opted-in public-fixture trace from
the pinned upstream implementation. Compact wave lookup rewrites its IDs
before the upstream trace hook; do not use that mode for this converter.
"""
import argparse
import json
import math
from pathlib import Path
import struct
import sys

MAX_BYTES = 256 * 1024 * 1024
MAX_RECORDS = 1_000_000
MAX_ROUTES = 65536
MAX_TOTAL_ROUTES = 10_000_000


def unpack(stream, fmt):
    fmt = "<" + fmt
    size = struct.calcsize(fmt)
    data = stream.read(size)
    if len(data) != size:
        raise ValueError("truncated MCT1 trace")
    return struct.unpack(fmt, data)


def header(stream):
    if stream.read(4) != b"MCT1":
        raise ValueError("unsupported trace format")
    layers, active, groups = unpack(stream, "III")
    if not 1 <= layers <= 4096 or not 1 <= groups <= layers or not 1 <= active <= 65536:
        raise ValueError("invalid trace header geometry")
    mapping = {}
    geometry = []
    for bank in range(groups):
        device, experts, count = unpack(stream, "III")
        if not active <= experts <= 65536 or not 1 <= count <= layers:
            raise ValueError("invalid bank geometry")
        layer_ids = unpack(stream, "I" * count)
        split, split_sum, host_bytes, device_bytes, alignment, tensors = unpack(stream, "ddQQQI")
        if (not math.isfinite(split) or not math.isfinite(split_sum) or split < 0
                or split_sum <= 0 or alignment == 0 or not 1 <= tensors <= 256):
            raise ValueError("invalid trace bank header")
        sizes = unpack(stream, "Q" * tensors)
        if not all(sizes):
            raise ValueError("zero expert tensor stride")
        for layer in layer_ids:
            if layer >= layers or layer in mapping:
                raise ValueError("invalid or duplicate layer")
            mapping[layer] = (bank, experts)
        geometry.append({"bank": bank, "device": device, "layers": list(layer_ids),
                         "experts": experts, "expert_payload_bytes": sum(sizes),
                         "alignment": alignment, "host_bytes": host_bytes,
                         "device_host_bytes": device_bytes})
    return active, mapping, geometry


def read_trace(stream, *, include_tokens=False):
    active, mapping, geometry = header(stream)
    rows = []
    total_routes = 0
    while True:
        first = stream.read(4)
        if not first:
            break
        if len(first) != 4:
            raise ValueError("truncated MCT1 record")
        layer = struct.unpack("<i", first)[0]
        used, count = unpack(stream, "ii")
        if (layer not in mapping or not 1 <= used <= active
                or not 1 <= count <= MAX_ROUTES or count % used
                or len(rows) >= MAX_RECORDS or total_routes + count > MAX_TOTAL_ROUTES):
            raise ValueError("invalid or oversized route record")
        bank, experts = mapping[layer]
        ids = unpack(stream, "i" * count)
        if any(e < 0 or e >= experts for e in ids):
            raise ValueError("invalid expert ID")
        total_routes += count
        row = {"bank": bank, "layer": layer, "experts": list(ids)}
        if include_tokens:
            row["tokens"] = count // used
        rows.append(row)
    if not rows:
        raise ValueError("empty trace records")
    return geometry, rows


def summarize_public_trace(path, native_geometry=None, native_counts=None):
    """Bounded smoke-only replay; export no per-route IDs or file paths."""
    from cache_replay import replay
    from class_lru_replay import replay_class_lru
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 4*1024*1024:
        raise ValueError("invalid public trace file")
    with path.open("rb") as stream:
        banks, rows = read_trace(stream, include_tokens=True)
    if len(rows) > 10000 or sum(len(row["experts"]) for row in rows) > 100000:
        raise ValueError("public smoke trace exceeds route cap")
    batches = [(row["bank"], tuple(dict.fromkeys((row["layer"], e)
               for e in row["experts"]))) for row in rows]
    results = [{"slots_per_bank": slots, "policy": policy, **replay(batches, slots, policy)}
               for slots in (54, 108, 216, 432) for policy in ("lru", "lfu", "belady")]
    results += [{"slots_per_bank": slots, "policy": "native-class-lru-approx", **replay_class_lru(rows, slots)}
                for slots in (54, 108, 216, 432)]
    from bank_geometry import match_trace
    verified_geometry = match_trace(banks,native_geometry)
    # The raw trace remains local and is deleted by the supervisor. Export
    # only aggregate comparisons. Equal total counters do not prove parity.
    actual_replay = None
    if verified_geometry is not None:
        from native_policy_replay import compare
        actual_replay = compare(rows,banks,native_geometry)
        baseline = actual_replay["results"][0]
        if (baseline.get("status")=="simulated" and native_counts and
                native_counts.get("cpu_misses")==0 and type(native_counts.get("cache_hits")) is int
                and type(native_counts.get("cache_misses")) is int):
            actual_replay["baseline_counter_check"]={
                "native_hits":native_counts["cache_hits"],"native_misses":native_counts["cache_misses"],
                "aggregate_match":baseline["hits"]==native_counts["cache_hits"] and baseline["misses"]==native_counts["cache_misses"],
                "native_parity_verified":False}
    return {"schema": "expert-public-trace-summary/v1", "records": len(rows),
            "routes": sum(len(row["experts"]) for row in rows),
            "banks": len(banks), "simulation_only": True,
            "actual_slots_verified": verified_geometry is not None, "native_bank_geometry":verified_geometry,
            "native_parity_verified":False, "actual_geometry_replay":actual_replay, "results": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace", type=Path)
    parser.add_argument("--confirm-standard-public-fixture", required=True, action="store_true")
    args = parser.parse_args()
    if args.trace.stat().st_size > MAX_BYTES:
        parser.error("trace exceeds supported size")
    with args.trace.open("rb") as stream:
        geometry, rows = read_trace(stream)
    print(json.dumps({"schema": "expert-trace-geometry/v1", "banks": geometry,
                      "records": len(rows)}, separators=(",", ":")), file=sys.stderr)
    for row in rows:
        print(json.dumps(row, separators=(",", ":")))


if __name__ == "__main__":
    main()
