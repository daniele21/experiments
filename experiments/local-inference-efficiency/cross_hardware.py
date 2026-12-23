"""Cross-hardware efficiency evidence: native import and matching, no model launch."""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
from pathlib import Path
import re
import statistics
import uuid

ROOT = Path(__file__).resolve().parent
SCHEMA = "cross-hardware-efficiency/v1"
LIMIT = 4_000_000
PROFILES = {
    "canary": {"n_prompt": [128, 512], "n_gen": 128, "n_depth": [0], "repetitions": 3},
    "context": {"n_prompt": [512, 2048], "n_gen": 128, "n_depth": [0, 2048, 8192], "repetitions": 5},
}
# Compare exact settings rather than treating a CUDA/Metal label as equivalence.
REQUIRED_CONFIG = ("n_batch", "n_ubatch", "n_threads", "type_k", "type_v",
                   "n_gpu_layers", "flash_attn", "no_kv_offload", "n_cpu_moe")
OPTIONAL_CONFIG = ("split_mode", "use_mmap", "use_direct_io", "load_mode", "lazy_mode",
                   "embeddings", "no_op_offload", "no_host", "repack", "fit_target",
                   "fit_min_ctx", "cpu_strict", "poll", "tensor_split",
                   "tensor_buft_overrides")
SAFE_TEXT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/+ -]{0,159}")
SHA = re.compile(r"[0-9a-f]{64}")
COMMIT = re.compile(r"[0-9a-f]{40}")


def read_json(path: Path):
    with path.open("rb") as handle:
        raw = handle.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise ValueError("JSON evidence exceeds limit")
    return json.loads(raw)


def positive(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
        raise ValueError("Expected finite positive measurement")
    return value


def nonnegative_int(value):
    if type(value) is not int or value < 0:
        raise ValueError("Expected nonnegative integer")
    return value


def safe_label(value):
    if not isinstance(value, str) or not SAFE_TEXT.fullmatch(value) or ".." in value or value.startswith("/"):
        raise ValueError("Invalid public label")
    return value


def digest(value, pattern=SHA):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError("Expected exact digest or source commit")
    return value


def plan(profile):
    p = PROFILES[profile]
    return {
        "schema": SCHEMA, "profile": profile, "status": "planned",
        "model_load_authorized": False,
        "arms": ["metal", "cuda-gb10"],
        "workload": p,
        "command_template": [
            "llama-bench", "-m", "REVIEWED_MODEL_FIRST_SHARD",
            "-p", ",".join(map(str, p["n_prompt"])), "-n", str(p["n_gen"]),
            "-d", ",".join(map(str, p["n_depth"])), "-r", str(p["repetitions"]),
            "-ngl", "99", "-fa", "1", "-b", "512", "-ub", "128",
            "-t", "8", "-ctk", "f16", "-ctv", "f16", "-o", "json",
        ],
        "notes": [
            "Native llama-bench synthetic pp/tg tests, not HTTP TTFT.",
            "Review exact upstream help, backend offload logs and physical admission first.",
            "Plan never starts a process; large models and long contexts need separate qualification.",
        ],
    }


def _config_value(value):
    # Allow only scalar configuration tokens; never copy paths or free-form strings.
    if value is None or type(value) is bool:
        return value
    if type(value) is int:
        return value
    if type(value) is str and re.fullmatch(r"[A-Za-z0-9_.+,-]{1,48}", value):
        return value
    raise ValueError("Unsupported native config value; review upstream format")


def _row(raw, receipt):
    if not isinstance(raw, dict):
        raise ValueError("Invalid native row")
    commit = raw.get("build_commit")
    if (not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{7,40}", commit)
            or not receipt["source_commit"].startswith(commit)):
        raise ValueError("Native build commit does not match receipt")
    backend = str(raw.get("backends", ""))
    gpu = str(raw.get("gpu_info", ""))
    if receipt["arm"] == "cuda-gb10":
        if "CUDA" not in backend.split(",") and not re.search(r"\bCUDA\b", backend):
            raise ValueError("Missing CUDA backend")
        if not re.search(r"\bGB10\b", gpu):
            raise ValueError("Missing GB10 GPU identity")
    elif not re.search(r"\bMetal\b", backend, re.I) or "Apple" not in gpu:
        raise ValueError("Missing Apple Metal GPU identity")
    prompt = nonnegative_int(raw.get("n_prompt"))
    gen = nonnegative_int(raw.get("n_gen"))
    depth = nonnegative_int(raw.get("n_depth"))
    if not ((prompt > 0) ^ (gen > 0)):
        raise ValueError("Only isolated pp or tg measurements accepted")
    p = PROFILES[receipt["profile"]]
    if (depth not in p["n_depth"] or (prompt and prompt not in p["n_prompt"])
            or (gen and gen != p["n_gen"])):
        raise ValueError("Workload outside reviewed profile")
    if any(key not in raw for key in REQUIRED_CONFIG):
        raise ValueError("Missing required native configuration")
    cfg = {key: _config_value(raw[key]) for key in REQUIRED_CONFIG}
    cfg.update({key: _config_value(raw[key]) for key in OPTIONAL_CONFIG if key in raw})
    if cfg["n_gpu_layers"] not in (99, -1) or cfg["n_cpu_moe"] != 0:
        raise ValueError("Initial campaign requires full GPU-offload configuration")
    # Requested offload is NOT proof that allocation/offload actually succeeded.
    samples = raw.get("samples_ts")
    if not isinstance(samples, list) or len(samples) != p["repetitions"]:
        raise ValueError("Exact repetition count and native samples required")
    samples = [positive(value) for value in samples]
    return {
        "kind": "prefill" if prompt else "decode",
        "n_prompt": prompt, "n_gen": gen, "n_depth": depth,
        "config": cfg,
        "samples_tps": samples, "median_tps": statistics.median(samples),
        "mean_tps": statistics.mean(samples), "stdev_tps": statistics.stdev(samples),
        "native_avg_tps": positive(raw.get("avg_ts")),
        "ttft_s": None, "peak_unified_memory_bytes": None, "joules_per_token": None,
    }


def import_native(raw, receipt):
    """Sanitize native JSON and keep operator assertions distinct from proof."""
    if not isinstance(receipt, dict) or receipt.get("arm") not in {"metal", "cuda-gb10"}:
        raise ValueError("Reviewed arm receipt required")
    if receipt.get("profile") not in PROFILES:
        raise ValueError("Unknown workload profile")
    if receipt.get("reviewed_exclusive_run") is not True:
        raise ValueError("Explicit operator-reviewed exclusive run required")
    if receipt.get("reviewed_full_offload") is not True:
        raise ValueError("Explicit reviewed offload log required")
    clean = {
        "arm": receipt["arm"], "profile": receipt["profile"],
        "model": safe_label(receipt.get("model")),
        "quantization": safe_label(receipt.get("quantization")),
        "source_commit": digest(receipt.get("source_commit"), COMMIT),
        "binary_sha256": digest(receipt.get("binary_sha256")),
        "artifact_manifest_sha256": digest(receipt.get("artifact_manifest_sha256")),
        "reviewed_exclusive_run": True, "reviewed_full_offload": True,
    }
    if not isinstance(raw, list) or not raw or len(raw) > 40:
        raise ValueError("Expected bounded llama-bench JSON array")
    rows = [_row(row, clean) for row in raw]
    expected = {(p, 0, d) for p in PROFILES[clean["profile"]]["n_prompt"]
                for d in PROFILES[clean["profile"]]["n_depth"]}
    expected |= {(0, PROFILES[clean["profile"]]["n_gen"], d)
                 for d in PROFILES[clean["profile"]]["n_depth"]}
    actual = [(r["n_prompt"], r["n_gen"], r["n_depth"]) for r in rows]
    if len(actual) != len(set(actual)) or set(actual) != expected:
        raise ValueError("Incomplete or duplicated native workload matrix")
    return {
        "schema": SCHEMA, "run_id": uuid.uuid4().hex,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "scope": "native_llama_bench_import", "status": "operator_reviewed_import",
        "identity_verified": False, "hardware_qualified": False,
        "receipt": clean, "rows": rows,
    }


def compare(left, right):
    if any(r.get("schema") != SCHEMA or r.get("scope") != "native_llama_bench_import"
           or r.get("status") != "operator_reviewed_import" for r in (left, right)):
        raise ValueError("Only imported native runs can be compared")
    a, b = left["receipt"], right["receipt"]
    if {a["arm"], b["arm"]} != {"metal", "cuda-gb10"}:
        raise ValueError("Expected one Metal and one GB10 CUDA arm")
    if a["arm"] == "cuda-gb10":
        left, right, a, b = right, left, b, a
    for field in ("profile", "model", "quantization", "source_commit", "artifact_manifest_sha256"):
        if a[field] != b[field]:
            raise ValueError("Unmatched " + field)
    def key(row):
        return row["n_prompt"], row["n_gen"], row["n_depth"]
    lm = {key(r): r for r in left["rows"]}
    rm = {key(r): r for r in right["rows"]}
    if not lm or set(lm) != set(rm) or len(lm) != len(left["rows"]) or len(rm) != len(right["rows"]):
        raise ValueError("Unmatched workload rows")
    result = []
    for k in sorted(lm):
        l, r = lm[k], rm[k]
        if l["config"] != r["config"]:
            raise ValueError("Unmatched native configuration")
        metal = statistics.median([positive(v) for v in l["samples_tps"]])
        cuda = statistics.median([positive(v) for v in r["samples_tps"]])
        result.append({"kind": "prefill" if k[0] else "decode",
                       "n_prompt": k[0], "n_gen": k[1], "n_depth": k[2],
                       "metal_median_tps": metal, "cuda_median_tps": cuda,
                       "cuda_over_metal": cuda / metal})
    return {"schema": SCHEMA, "status": "matched_operator_reviewed_screening",
            "model": a["model"], "quantization": a["quantization"],
            "metal_run_id": left["run_id"], "cuda_run_id": right["run_id"],
            "identity_verified": False, "rows": result,
            "note": "Descriptive native comparison; receipt assertions are not independent device proof."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("plan")
    p.add_argument("--profile", choices=PROFILES, default="canary")
    p = sub.add_parser("import-native")
    p.add_argument("raw", type=Path)
    p.add_argument("receipt", type=Path)
    p = sub.add_parser("compare")
    p.add_argument("left", type=Path)
    p.add_argument("right", type=Path)
    args = parser.parse_args()
    if args.command == "plan":
        print(json.dumps(plan(args.profile), indent=2))
    elif args.command == "import-native":
        result = import_native(read_json(args.raw), read_json(args.receipt))
        out = ROOT / "results/cross-hardware"
        out.mkdir(parents=True, exist_ok=True)
        path = out / (result["run_id"] + ".json")
        with path.open("x") as handle:
            json.dump(result, handle, indent=2, allow_nan=False)
        print(path)
    else:
        print(json.dumps(compare(read_json(args.left), read_json(args.right)), indent=2, allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
