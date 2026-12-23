"""Read-only qualification evidence and optional loopback decoding telemetry."""
from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener

MODEL = "qwen3.8-27b-ud-q4km-thinking"


def read_object(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def discover_qualifications(root: Path) -> list[tuple[Path, dict, float]]:
    items = []
    for path in (root / "scratch").glob("*/qualification.progress.json"):
        state = read_object(path)
        if (state.get("schema_version") == 1 and state.get("campaign") == path.parent.name
                and state.get("suite") == "advanced" and state.get("profile") == "smoke"
                and state.get("model_key") == MODEL):
            try:
                items.append((path, state, path.stat().st_mtime))
            except OSError:
                continue
    return items


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def loopback_json(port: int, path: str) -> Any:
    # Disable proxy inheritance; this telemetry is local-only and read-only.
    opener = build_opener(ProxyHandler({}), NoRedirect())
    with opener.open(f"http://127.0.0.1:{port}{path}", timeout=0.5) as response:
        return json.load(response)


def port_number(value: Any) -> bool:
    return type(value) is int and 1 <= value <= 65535


def process_alive(pid: Any) -> bool:
    if type(pid) is not int or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def active_probe(state: dict, now: float) -> bool:
    started = state.get("step_started_at")
    return (state.get("phase") in {"baseline", "budget"}
            and isinstance(started, (int, float)) and 0 <= now - started <= 620
            and process_alive(state.get("pid")))


def decoded_tokens(state: dict, now: float, get=loopback_json) -> int | None:
    """Only native decoded tokens; Korgis output chunks are not token counts.

    Qualification must be the exclusive workload. On ambiguous/unavailable
    slot telemetry return unknown; the final usage remains authoritative.
    """
    port = state.get("port")
    if not active_probe(state, now) or not port_number(port):
        return None
    try:
        health = get(port, "/health")
        if (health.get("ok") is not True or health.get("backend") != "llama_server"
                or health.get("model_key") != MODEL):
            return None
        backend_port = health.get("llama_server_port")
        if not port_number(backend_port) or backend_port == port:
            return None
        status = get(port, "/status")
        model = status.get("models", {}).get(MODEL, {})
        if (status.get("default_model") != MODEL or model.get("active_requests") != 1
                or model.get("max_concurrent_requests") != 1):
            return None
        slots = get(backend_port, "/slots")
        if not isinstance(slots, list) or len(slots) != 1:
            return None
        slot = slots[0]
        if slot.get("is_processing") is not True or type(slot.get("id_task")) is not int:
            return None
        count = slot.get("next_token", {}).get("n_decoded")
        return count if type(count) is int and count >= 0 else None
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def elapsed(seconds: Any) -> str:
    if not isinstance(seconds, (int, float)) or not 0 <= seconds < 1e10:
        return "--:--:--"
    n = int(seconds)
    return f"{n//3600:02d}:{n//60%60:02d}:{n%60:02d}"


def counter(value: Any) -> str:
    return str(value) if type(value) is int and value >= 0 else "--"


def render_qualification(path: Path, state: dict, now: float | None = None, get=loopback_json) -> str:
    now = time.time() if now is None else now
    phase = state.get("phase")
    finished = phase == "finished"
    alive = process_alive(state.get("pid"))
    stale = not finished and (not alive or (phase in {"baseline", "budget"} and not active_probe(state, now)))
    status = state.get("status", "not_run") if finished else "interrupted/stale" if stale else phase
    label = {"validating": "Validating model and artifact", "baseline": "Uncapped control",
             "budget": "Budget probe", "between_probes": "Preparing next probe"}.get(status, status)
    budgets = [b for b in state.get("budgets", []) if type(b) is int] if isinstance(state.get("budgets"), list) else []
    raw_points = state.get("points")
    points = {p["budget"]: p for p in raw_points if isinstance(p, dict)
              and type(p.get("budget")) is int} if isinstance(raw_points, list) else {}
    baseline = state.get("baseline")
    done = int(isinstance(baseline, dict)) + sum(b in points for b in budgets)
    total = len(budgets) + 1
    width = 24
    filled = width * done // total
    ended_at = state.get("updated_at", now) if finished else now
    started_at = state.get("started_at", now)
    total_elapsed = ended_at - started_at if isinstance(ended_at, (int, float)) and isinstance(started_at, (int, float)) else None
    lines = [f"QUALIFICATION | {label}",
             f"  {'█'*filled}{'░'*(width-filled)} {done}/{total} probes"
             f" | elapsed {elapsed(total_elapsed)}",
             f"  {'Probe':<15} {'Status':<20} {'Completion':>10} {'Reasoning':>10} {'Elapsed':>10}"]
    for budget in [None, *budgets]:
        result = baseline if budget is None else points.get(budget)
        active = not stale and not finished and ((budget is None and phase == "baseline")
                 or (budget is not None and phase == "budget" and state.get("current_budget") == budget))
        name = "Uncapped" if budget is None else f"Budget {budget}"
        if isinstance(result, dict):
            lines.append(f"  {name:<15} {str(result.get('status') or 'DONE'):<20}"
                         f" {counter(result.get('completion_tokens')):>10}"
                         f" {counter(result.get('reasoning_tokens')):>10}"
                         f" {elapsed(result.get('elapsed_seconds')):>10}")
        elif active:
            lines.append(f"  {name:<15} {'ACTIVE':<20} {'--':>10} {'--':>10}"
                         f" {elapsed(now-state['step_started_at']):>10}")
        else:
            lines.append(f"  {name:<15} {'NOT RUN' if finished or stale else 'QUEUED':<20}")
    if not stale and phase in {"baseline", "budget"}:
        count = decoded_tokens(state, now, get)
        # Discard data if the step changed during HTTP polling.
        fresh = read_object(path)
        if any(fresh.get(k) != state.get(k) for k in ("phase", "step_started_at", "pid", "current_budget")):
            count = None
        lines.append(f"  Native decoded tokens (live): {counter(count)}"
                     + (" | unavailable / awaiting exclusive slot" if count is None else " | combined, not reasoning-only"))
    if stale:
        lines.append("  Qualification process is no longer active or probe deadline exceeded.")
    if finished:
        lines.append("  Benchmark " + ("may start (qualification passed)." if str(status).startswith("pass_")
                                       else "blocked by qualification."))
    lines.append("  Final completion/reasoning counters are provider usage; -- means unavailable.")
    return "\n".join(lines)
