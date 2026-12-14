"""One explicitly reviewed 1/2/4-client wave against an existing local endpoint."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import http.client
import json
import platform
import statistics
import threading
import time
import uuid

import cross_hardware
import device_timeline
import lab
import stream_probe

SCHEMA = "cross-hardware-efficiency/v1"
CLIENTS = (1, 2, 4)
OUTPUT = 128
PROMPT_VERSION = "local-ai-wave-v1"
TOPICS = ("privacy", "latency", "offline access", "resource control")


def aggregate(results, elapsed):
    successful = [r for r in results if r.get("status") == "observed"]
    counts = [r["metrics"].get("completion_tokens") for r in successful]
    complete = len(successful) == len(results) and bool(results)
    tokens = sum(counts) if complete and all(type(n) is int and n >= 0 for n in counts) else None
    content = [r["metrics"]["first_content_s"] for r in successful
               if r["metrics"].get("first_content_s") is not None]
    durations = [r["metrics"]["elapsed_s"] for r in successful]
    return {
        "requests": len(results), "successful_requests": len(successful),
        "failed_requests": len(results) - len(successful),
        "wave_elapsed_s": elapsed,
        "requests_per_second": len(successful) / elapsed if elapsed > 0 else None,
        "completion_tokens": tokens,
        "aggregate_completion_tokens_per_second": tokens / elapsed if tokens is not None and elapsed > 0 else None,
        "median_first_content_s": statistics.median(content) if content else None,
        "median_request_elapsed_s": statistics.median(durations) if durations else None,
        "max_request_elapsed_s": max(durations) if durations else None,
        "native_decode_tps": None, "ttft_token_s": None, "joules_per_token": None,
    }


def _request(address, model, slot, before, stop, barrier):
    conn = response = None
    try:
        barrier.wait(timeout=5)
        if stop.is_set():
            raise RuntimeError("Wave aborted")
        stream_probe._guard(before)
        conn = http.client.HTTPConnection(*address, timeout=5)
        started = time.monotonic()
        body = {"model": model, "messages": [{"role": "user", "content":
                 f"Explain ten practical considerations of local AI related to {TOPICS[slot]}. Use short sentences."}],
                "max_tokens": OUTPUT, "temperature": 0, "stream": True,
                "stream_options": {"include_usage": True}}
        conn.request("POST", "/v1/chat/completions", body=json.dumps(body),
                     headers={"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200 or response.headers.get_content_type() != "text/event-stream":
            raise ValueError("Expected HTTP 200 SSE")

        def guard():
            if stop.is_set():
                raise RuntimeError("Wave aborted")
            stream_probe._guard(before)

        def set_timeout(seconds):
            if conn.sock is not None:
                conn.sock.settimeout(seconds)

        metrics = stream_probe.consume(response, start=started, guard=guard, set_timeout=set_timeout)
        if metrics["first_content_s"] is None:
            raise ValueError("No visible content")
        return {"slot": slot, "status": "observed", "metrics": metrics}
    except (OSError, ValueError, RuntimeError, TypeError, AttributeError, http.client.HTTPException):
        stop.set()
        return {"slot": slot, "status": "failed", "metrics": {}}
    finally:
        if response is not None:
            response.close()
        if conn is not None:
            conn.close()


def run(endpoint, model, engine, arm, clients, confirm, prior, quantization=None):
    if clients not in CLIENTS or not confirm:
        raise ValueError("Explicit qualification and a single 1/2/4-client wave required")
    if clients > 1 and not prior:
        raise ValueError("Review lower-concurrency wave and confirm before increasing")
    if arm not in {"metal", "cuda-gb10"} or engine not in {"llama.cpp", "vLLM", "Korgis"}:
        raise ValueError("Explicit reviewed engine/hardware labels required")
    model = cross_hardware.safe_label(model)
    quantization = cross_hardware.safe_label(quantization) if quantization is not None else None
    if (arm == "metal" and platform.system() != "Darwin") or (
        arm == "cuda-gb10" and device_timeline.device_sample()[0] != "nvidia-gb10"
    ):
        raise ValueError("Local host does not match declared hardware")
    address = lab.endpoint(endpoint)
    before = stream_probe.memory()
    report = {
        "schema": SCHEMA, "run_id": uuid.uuid4().hex,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "scope": "concurrent_http_sse_wave", "status": "blocked",
        "identity_verified": False, "comparable": False,
        "arm": arm, "engine": engine, "model": model, "quantization": quantization, "clients": clients,
        "workload": PROMPT_VERSION, "max_output_tokens": OUTPUT,
        "memory_before": before, "metrics": {}, "requests": [], "timeline": [],
    }
    try:
        if not before["safe"] or before["swap_bytes"] is None:
            report["reason"] = "Host memory guard refused"
            return report
        listing = lab.request(address, "GET", "/v1/models")
        if not any(isinstance(m, dict) and m.get("id") == model for m in listing.get("data", [])):
            report["reason"] = "Requested served model missing"
            return report
        stream_probe._guard(before)
        stop, done = threading.Event(), threading.Event()
        barrier = threading.Barrier(clients + 1)
        timeline = report["timeline"]
        start = time.monotonic()
        timeline.append(device_timeline.sample(start))
        stream_probe._guard(before)

        def watch():
            # Device samples are sampled during the same observation window;
            # not attributed to individual requests. Guard independent of SSE arrival.
            while not done.wait(1) and len(timeline) < 70:
                timeline.append(device_timeline.sample(start))
                try:
                    stream_probe._guard(before)
                except RuntimeError:
                    stop.set()
                if time.monotonic() - start > 60:
                    stop.set()

        monitor = threading.Thread(target=watch, daemon=True)
        monitor.start()
        try:
            with ThreadPoolExecutor(max_workers=clients) as pool:
                futures = [pool.submit(_request, address, model, slot, before, stop, barrier)
                           for slot in range(clients)]
                wave_start = time.monotonic()
                barrier.wait(timeout=5)
                results = [f.result() for f in futures]
                wave_end = time.monotonic()
                elapsed = wave_end - wave_start
        finally:
            done.set()
            monitor.join(timeout=3)
        if not monitor.is_alive():
            timeline.append(device_timeline.sample(start))
        else:
            timeline = list(timeline)
            report["timeline"] = timeline
        stream_probe._guard(before)
        report["requests"] = results
        report["metrics"] = aggregate(results, elapsed)
        report["telemetry_summary"] = device_timeline.summarize(timeline, 1, completed=not monitor.is_alive())
        report["status"] = "observed" if not stop.is_set() and all(
            r["status"] == "observed" for r in results) else "failed"
        if report["status"] == "observed" and not monitor.is_alive():
            energy = device_timeline.workload_sensor_energy(timeline, wave_start - start, wave_end - start, 1)
            tokens = report["metrics"]["completion_tokens"]
            report["metrics"]["wave_sensor_joules_estimate"] = energy
            report["metrics"]["sensor_joules_per_completion_token_estimate"] = (
                energy / tokens if energy is not None and tokens is not None and tokens > 0 else None
            )
        if report["status"] != "observed":
            report["reason"] = "Wave failed or host guard refused; verify external runtime idle"
    except (OSError, ValueError, RuntimeError, TypeError, http.client.HTTPException):
        report["status"] = "failed"
        report["reason"] = "Endpoint or guard failure; verify external runtime idle"
    finally:
        report["memory_after"] = stream_probe.memory()
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--endpoint", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--quantization", required=True, help="Reviewed deployment quantization label")
    parser.add_argument("--engine", choices=("llama.cpp", "vLLM", "Korgis"), required=True)
    parser.add_argument("--arm", choices=("metal", "cuda-gb10"), required=True)
    parser.add_argument("--clients", type=int, choices=CLIENTS, required=True)
    parser.add_argument("--confirm-qualified-exclusive-runtime", action="store_true", required=True)
    parser.add_argument("--confirm-lower-concurrency-reviewed", action="store_true")
    args = parser.parse_args()
    report = run(args.endpoint, args.model, args.engine, args.arm, args.clients,
                 args.confirm_qualified_exclusive_runtime, args.confirm_lower_concurrency_reviewed, args.quantization)
    print(device_timeline.save(report))
    return 0 if report["status"] == "observed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
