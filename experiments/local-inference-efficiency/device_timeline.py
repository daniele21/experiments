"""Bounded read-only device timeline; never launches inference or changes clocks."""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import math
import platform
from pathlib import Path
import subprocess
import time
import uuid

import stream_probe

ROOT = Path(__file__).resolve().parent
SCHEMA = "cross-hardware-efficiency/v1"
FIELDS = (
    ("utilization.gpu", "gpu_utilization_pct", 100),
    ("utilization.memory", "memory_controller_utilization_pct", 100),
    ("temperature.gpu", "gpu_temperature_c", 150),
    ("power.draw", "reported_power_w", None),
    ("clocks.current.sm", "sm_clock_mhz", None),
)
NAMES = {"NVIDIA GB10", "NVIDIA GB10 Grace Blackwell Superchip"}
MAX_SECONDS = 300
MIN_INTERVAL = 1.0


def _query():
    return subprocess.run(
        ("nvidia-smi", "--query-gpu=name," + ",".join(f[0] for f in FIELDS),
         "--format=csv,noheader,nounits"),
        capture_output=True, text=True, check=True, timeout=2,
    ).stdout


def value(raw, upper=None):
    try:
        n = float(raw)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) and n >= 0 and (upper is None or n <= upper) else None


def device_sample(query=_query):
    metrics = {key: None for _, key, _ in FIELDS}
    if platform.system() != "Linux" or platform.machine().lower() not in ("aarch64", "arm64"):
        return None, metrics
    try:
        rows = list(csv.reader(query().strip().splitlines(), skipinitialspace=True))
        if len(rows) != 1 or len(rows[0]) != len(FIELDS) + 1 or rows[0][0].strip() not in NAMES:
            return None, metrics
        for raw, (_, key, maximum) in zip(rows[0][1:], FIELDS):
            metrics[key] = value(raw, maximum)
        return "nvidia-gb10", metrics
    except (OSError, subprocess.SubprocessError, csv.Error):
        return None, metrics


def sample(start, *, clock=time.monotonic, query=_query):
    memory = stream_probe.memory()
    device, metrics = device_sample(query)
    return {
        "elapsed_s": max(0.0, clock() - start),
        "device": device,
        "host_available_bytes": memory.get("available_bytes"),
        "host_total_bytes": memory.get("total_bytes"),
        "swap_bytes": memory.get("swap_bytes"),
        "native_pressure": memory.get("native_pressure"),
        **metrics,
    }


def summarize(rows, interval, *, completed):
    """Trapezoids on valid adjacent GB10 sensor readings only; never bridge gaps."""
    energy = covered = 0.0
    for a, b in zip(rows, rows[1:]):
        gap = b["elapsed_s"] - a["elapsed_s"]
        p, q = a.get("reported_power_w"), b.get("reported_power_w")
        if (a.get("device") == b.get("device") == "nvidia-gb10"
                and value(p) is not None and value(q) is not None
                and 0 < gap <= 2.5 * interval):
            energy += gap * (p + q) / 2
            covered += gap
    span = rows[-1]["elapsed_s"] - rows[0]["elapsed_s"] if len(rows) > 1 else 0
    coverage = min(1.0, covered / span) if span > 0 else None

    def extreme(key, fn):
        values = [r[key] for r in rows if value(r.get(key)) is not None]
        return fn(values) if values else None

    return {
        "sample_count": len(rows),
        "sample_span_s": span,
        "power_covered_s": covered,
        "power_coverage_fraction": coverage,
        "observed_interval_sensor_joules": energy if covered > 0 else None,
        "sample_window_sensor_joules": energy if completed and coverage is not None and coverage >= 0.95 else None,
        "sampled_peak_gpu_temperature_c": extreme("gpu_temperature_c", max),
        "sampled_peak_reported_power_w": extreme("reported_power_w", max),
        "sampled_min_host_available_bytes": extreme("host_available_bytes", min),
        "sampled_peak_swap_bytes": extreme("swap_bytes", max),
        "peak_unified_memory_bytes": None,
        "joules_per_token": None,
    }


def workload_sensor_energy(rows, start, end, interval):
    """Estimate device sensor joules inside an exactly bracketed workload.

    Require full coverage by adjacent valid samples; interpolate at boundaries,
    never extrapolate or bridge missing/long-gap observations.
    """
    if not (math.isfinite(start) and math.isfinite(end) and 0 <= start < end):
        return None
    if len(rows) < 3:
        return None
    energy = covered = 0.0
    for a, b in zip(rows, rows[1:]):
        x, y = a["elapsed_s"], b["elapsed_s"]
        if y <= x:
            return None
        lo, hi = max(x, start), min(y, end)
        if hi <= lo:
            continue
        p, q = a.get("reported_power_w"), b.get("reported_power_w")
        if (a.get("device") != "nvidia-gb10" or b.get("device") != "nvidia-gb10"
                or value(p) is None or value(q) is None or y - x > 2.5 * interval):
            return None
        left = p + (q - p) * (lo - x) / (y - x)
        right = p + (q - p) * (hi - x) / (y - x)
        energy += (hi - lo) * (left + right) / 2
        covered += hi - lo
    if not math.isclose(covered, end - start, rel_tol=1e-8, abs_tol=1e-8):
        return None
    return energy


def collect(seconds, interval, *, clock=time.monotonic, sleep=time.sleep, sampler=sample):
    if (type(seconds) is not int or not 1 <= seconds <= MAX_SECONDS
            or not math.isfinite(interval) or not MIN_INTERVAL <= interval <= 10):
        raise ValueError("Duration 1-300 seconds; interval 1-10 seconds")
    start = clock()
    rows = []
    completed = True
    try:
        while clock() - start < seconds and len(rows) < MAX_SECONDS + 1:
            rows.append(sampler(start, clock=clock))
            remaining = seconds - (clock() - start)
            if remaining <= 0:
                break
            sleep(min(interval, remaining))
    except KeyboardInterrupt:
        completed = False
    return {
        "schema": SCHEMA, "run_id": uuid.uuid4().hex,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "scope": "device_timeline", "status": "observed" if completed else "interrupted",
        "identity_verified": False, "comparable": False,
        "host": {"system": platform.system(), "machine": platform.machine()},
        "interval_s": interval, "requested_duration_s": seconds,
        "power_scope": "nvidia_smi_device_sensor_not_wall_or_process",
        "timeline": rows, "metrics": summarize(rows, interval, completed=completed),
    }


def save(report):
    out = ROOT / "results/cross-hardware"
    out.mkdir(parents=True, exist_ok=True)
    path = out / (report["run_id"] + ".json")
    with path.open("x") as handle:
        json.dump(report, handle, indent=2, allow_nan=False)
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seconds", type=int, default=60)
    parser.add_argument("--interval", type=float, default=1.0)
    args = parser.parse_args()
    report = collect(args.seconds, args.interval)
    print(save(report))
    return 0 if report["status"] == "observed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
