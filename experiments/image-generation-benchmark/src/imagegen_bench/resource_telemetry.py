"""Optional trial-scoped diagnostics. RSS is not unified GPU memory."""
from __future__ import annotations

import os
import platform
import threading
import time
from collections.abc import Callable
from typing import Any


class TrialSampler:
    def __init__(
        self, collect: Callable[[], dict[str, Any]], interval: float = 3.0,
    ) -> None:
        if interval < 1:
            raise ValueError("sampling interval must be at least one second")
        self.collect = collect
        self.interval = interval
        self.stop_event = threading.Event()
        self.samples: list[dict[str, Any]] = []
        self.thread = threading.Thread(target=self._sample, daemon=True)

    def _sample(self) -> None:
        while not self.stop_event.is_set():
            start = time.monotonic()
            try:
                row = self.collect()
            except Exception:  # noqa: BLE001 - optional diagnostics must not abort inference
                row = {"telemetry_error": "observation_unavailable"}
            self.samples.append({
                **row, "start_monotonic": start, "end_monotonic": time.monotonic(),
            })
            if self.stop_event.wait(self.interval):
                break

    def start(self) -> None:
        self.thread.start()

    def stop(self, begin: float, end: float) -> list[dict[str, Any]]:
        self.stop_event.set()
        self.thread.join()
        return [r for r in self.samples
                if begin <= r["start_monotonic"] <= r["end_monotonic"] <= end]


def mac_collector(port: int, sample: Callable, command: Callable) -> Callable:
    if platform.system() != "Darwin":
        raise RuntimeError("Mac diagnostics require macOS")
    if not 1 <= port <= 65535:
        raise ValueError("invalid sd-server port")

    def collect() -> dict[str, Any]:
        row = sample(port)
        rss = command("ps", "-o", "rss=", "-p", str(os.getpid()))
        row["python_rss_bytes"] = int(rss.strip()) * 1024 if rss and rss.strip().isdigit() else None
        return row

    return collect


def summarize_trial(rows: list[dict[str, Any]]) -> dict[str, Any]:
    def values(key: str) -> list[int]:
        return [r[key] for r in rows if isinstance(r.get(key), int)
                and not isinstance(r[key], bool) and r[key] >= 0]

    result: dict[str, Any] = {
        "sample_count": len(rows),
        "scope": "sampled_process_rss_and_host_diagnostics_not_unified_memory",
        "peak_pipeline_memory_bytes": None, "energy_j": None,
    }
    for key in ("python_rss_bytes", "sd_server_rss_bytes", "swap_used_bytes"):
        observed = values(key)
        result["sampled_peak_" + key] = max(observed) if observed else None
        result[key + "_coverage"] = len(observed)
    available = values("available_bytes")
    result["sampled_min_host_reclaimable_bytes"] = min(available) if available else None
    return result
