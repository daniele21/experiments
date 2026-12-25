"""Read-only live progress and provisional quality from MCB's persisted evidence."""
from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from statistics import mean
from typing import Any

import yaml

from .qualification_monitor import discover_qualifications, render_qualification

CORE_CAPS = (
    "structured-output", "qa-abstention", "mathematical-reasoning",
    "intent-classification", "oos-calibration",
)
STAGES = {
    "run.started": "Starting", "model.prepare.started": "Loading model",
    "model.prepare.completed": "Model ready", "capability.loading.started": "Loading dataset",
    "capability.started": "Running", "case.started": "Preparing case",
    "inference.started": "Generating response", "inference.completed": "Response received",
    "evaluation.started": "Evaluating", "evaluation.completed": "Evaluated",
    "case.completed": "Case recorded", "case.failed": "Case failed",
    "case.skipped": "Resuming", "capability.completed": "Task complete",
    "capability.aborted": "Task aborted", "model.release.started": "Releasing model",
    "capability.aggregated": "Aggregating", "run.completed": "Run ended",
}


def read_jsonl(path: Path) -> tuple[list[dict], bool]:
    """Ignore an incomplete final append; report malformed committed lines."""
    try:
        data = path.read_bytes()
    except FileNotFoundError:
        return [], False
    except OSError:
        return [], True
    rows, warning = [], False
    for line in data.splitlines(keepends=True):
        if not line.endswith(b"\n"):
            break
        try:
            row = json.loads(line)
            if not isinstance(row, dict):
                raise TypeError("not an object")
            rows.append(row)
        except (ValueError, UnicodeError, TypeError):
            warning = True
    return rows, warning


def meta(row: dict) -> dict:
    value = row.get("metadata")
    return value if isinstance(value, dict) else {}


def field_value(row: dict, key: str) -> Any:
    return row.get(key) or meta(row).get(key)


def kind(row: dict) -> str:
    return str(row.get("event_type") or row.get("event") or "")


def timestamp(row: dict) -> float | None:
    try:
        return datetime.fromisoformat(row["timestamp_utc"]).timestamp()
    except (KeyError, ValueError, TypeError, AttributeError):
        return None


def duration(seconds: float | None) -> str:
    if seconds is None:
        return "--:--:--"
    n = max(0, int(seconds))
    return f"{n//3600:02d}:{n//60%60:02d}:{n%60:02d}"


def text(value: Any) -> str:
    return "".join(c for c in str(value) if c.isprintable())


def bar(done: int, total: int | None, width: int = 18) -> str:
    if not total:
        return "░" * width
    n = min(width, max(0, int(width * done / total)))
    return "█" * n + "░" * (width - n)


def pct(value: float | None) -> str:
    return "   -- " if value is None else f"{value:6.1%}"


@dataclass(frozen=True)
class RunInfo:
    path: Path
    campaign: str
    profile: str
    models: tuple[str, ...]
    capabilities: tuple[str, ...]
    version: str
    modified: float


def run_info(path: Path) -> RunInfo | None:
    """Read only the initial run header, not every historical event."""
    events = path / "events.jsonl"
    try:
        modified = events.stat().st_mtime
        with events.open("rb") as stream:
            for _ in range(32):
                line = stream.readline()
                if not line or not line.endswith(b"\n"):
                    break
                row = json.loads(line)
                if isinstance(row, dict) and kind(row) == "run.started":
                    m = meta(row)
                    return RunInfo(
                        path, str(m.get("run_group") or path.name),
                        str(m.get("profile") or "unknown"),
                        tuple(m.get("model_keys") or ()),
                        tuple(m.get("capability_ids") or ()),
                        str(m.get("suite_version") or ""), modified,
                    )
    except (OSError, ValueError, UnicodeError):
        pass
    return None


def discover(root: Path, explicit: list[Path]) -> list[RunInfo]:
    paths = explicit or [
        p for folder in ("runs", "scratch")
        for p in (root / folder).glob("*") if p.is_dir()
    ]
    return [info for path in dict.fromkeys(paths) if (info := run_info(path)) is not None]


def configured_count(spec: dict, profile: str) -> int | None:
    tier = spec.get("benchmark", {}).get(profile, {})
    if isinstance(tier.get("max_cases"), int):
        return tier["max_cases"]
    counts = tier.get("datasets", {})
    if counts and all(isinstance(v, int) for v in counts.values()):
        return sum(counts.values())
    return None


def primary_metric(spec: dict) -> dict:
    return next((m for m in spec.get("metrics", []) if m.get("primary")), {})


def metric_score(records: list[dict], metric: dict) -> float | None:
    """Same reducers as MCB's primary metrics; unsupported reducers are unknown."""
    reducer = metric.get("reducer")
    if reducer == "oos_detection":
        label = (metric.get("options") or {}).get("oos_label", "other")
        return mean([
            float((r.get("expected") == label) == (r.get("prediction") == label))
            for r in records
        ]) if records else None
    if reducer not in {"mean", "rate"}:
        return None
    name = metric.get("field") or metric.get("name")
    values = []
    for r in records:
        if metric.get("source") == "task_metric":
            value = next((m.get("value") for m in r.get("metrics", [])
                          if m.get("name") == name), None)
        elif metric.get("source") == "evaluation":
            value = r.get(name)
        else:
            return None
        if isinstance(value, (int, float)) and (reducer == "rate" or not isinstance(value, bool)):
            values.append(float(value))
    return mean(values) if values else None


@dataclass
class Cell:
    model: str
    capability: str
    run: str
    planned: int | None
    metric: dict = field(default_factory=dict)
    exact_plan: bool = False
    completed: int = 0
    failed: int = 0
    invalid: int = 0
    evaluated: int = 0
    score: float | None = None
    recent: float | None = None
    status: str = "QUEUED"
    stage: str = ""
    case: str = ""
    last: float | None = None
    eta: float | None = None
    warning: bool = False

    @property
    def done(self) -> int:
        return self.completed + self.failed


def belongs(row: dict, model: str, cap: str) -> bool:
    return field_value(row, "model_key") == model and field_value(row, "capability_id") == cap


def snapshot_run(info: RunInfo, specs: dict, suite_version: str,
                 now: float) -> tuple[list[Cell], float | None]:
    events, ew = read_jsonl(info.path / "events.jsonl")
    states, sw = read_jsonl(info.path / "state.jsonl")
    evaluations, qw = read_jsonl(info.path / "evaluation.jsonl")
    starts = [i for i, e in enumerate(events) if kind(e) == "run.started"]
    current = events[starts[-1]:] if starts else events
    ended = any(kind(e) == "run.completed" for e in current)
    start_times = [timestamp(events[i]) for i in starts]
    started = next((v for v in start_times if v is not None), None)
    all_states = {s["case_id"]: s for s in states if s.get("case_id")}
    pairs = {(model, cap) for model in info.models for cap in info.capabilities}
    for row in events + states:
        model, cap = field_value(row, "model_key"), field_value(row, "capability_id")
        if model and cap:
            pairs.add((model, cap))

    cells = []
    for model, cap in sorted(pairs):
        spec = specs.get(cap, {})
        metric = primary_metric(spec) if not info.version or info.version == suite_version else {}
        cell = Cell(model, cap, info.path.name, configured_count(spec, info.profile), metric)
        mine = [e for e in events if belongs(e, model, cap)]
        live = [e for e in current if belongs(e, model, cap)]
        for e in mine:
            n = meta(e).get("planned_cases")
            if kind(e) == "capability.started" and type(n) is int and n >= 0:
                cell.planned, cell.exact_plan = n, True
        selected = {cid: s for cid, s in all_states.items() if belongs(s, model, cap)}
        complete = {cid: s for cid, s in selected.items() if s.get("status") == "completed"}
        cell.completed = len(complete)
        cell.failed = sum(s.get("status") == "failed" for s in selected.values())
        records = {}
        for row in evaluations:
            cid = row.get("case_id")
            s = complete.get(cid, {})
            if s and s.get("attempt") == row.get("attempt") and isinstance(row.get("record"), dict):
                records[cid] = row["record"]
        quality = list(records.values())
        cell.evaluated = len(quality)
        cell.invalid = sum(r.get("valid") is False for r in quality)
        cell.score = metric_score(quality, metric)
        cell.recent = metric_score(quality[-10:], metric)
        cell.warning = ew or sw or qw

        latest = live[-1] if live else None
        last_kind = kind(latest) if latest else ""
        cell.last = timestamp(latest) if latest else None
        cell.stage = STAGES.get(last_kind, last_kind)
        cell.case = str(field_value(latest, "sample_id") or field_value(latest, "case_id") or "") if latest else ""
        cap_end = any(kind(e) in {"capability.completed", "capability.aborted", "capability.failed"} for e in live)
        if cap_end or ended:
            cell.status = "DONE" if cell.exact_plan and cell.completed == cell.planned and not cell.failed and cell.evaluated == cell.completed else "PARTIAL"
        elif mine:
            cell.status = "ACTIVE" if live else "QUEUED"
        else:
            cell.status = "QUEUED"

        case_starts, times = {}, []
        for e in live:
            cid = field_value(e, "case_id")
            ts = timestamp(e)
            if not cid or ts is None:
                continue
            key = (cid, field_value(e, "attempt"))
            if kind(e) == "case.started":
                case_starts[key] = ts
            elif kind(e) == "case.completed" and key in case_starts:
                times.append(max(0, ts - case_starts.pop(key)))
        if cell.status == "ACTIVE" and cell.exact_plan and len(times) >= 3:
            remaining = max(0, cell.planned - cell.done)
            cell.eta = mean(times) * remaining
            if case_starts and remaining:
                cell.eta = max(0, cell.eta - max(0, now - max(case_starts.values())))
        cells.append(cell)
    return cells, started


def expected_rows(cells: list[Cell], models: set[str], capabilities: list[str],
                  specs: dict, profile: str) -> list[Cell]:
    seen = {(c.model, c.capability) for c in cells}
    return [
        Cell(model, cap, "not announced", configured_count(specs.get(cap, {}), profile),
             primary_metric(specs.get(cap, {})))
        for model in sorted(models) for cap in capabilities if (model, cap) not in seen
    ]


def render(cells: list[Cell], campaign: str, profile: str, now: float,
           started: float | None, color: bool = False) -> str:
    done = sum(c.done for c in cells)
    unknown = any(c.planned is None for c in cells)
    planned = None if unknown else sum(c.planned or 0 for c in cells)
    estimated = any(not c.exact_plan for c in cells)
    denominator = "?" if planned is None else str(planned)
    ratio = "" if not planned else f" ({done/planned:.1%})"
    active = [c for c in cells if c.status == "ACTIVE"]
    order = {cap: i for i, cap in enumerate(CORE_CAPS)}
    lines = [
        f"MCB LIVE | {text(campaign)} | {text(profile)}",
        f"PROGRESS  {bar(done, planned, 32)} {done}/{denominator}{ratio}"
        + ("  [plan provisional]" if estimated else ""),
        f"Correctness per capability | elapsed {duration(now-started if started is not None else None)}",
        (f"Completed cases {sum(c.completed for c in cells)} | technical failures {sum(c.failed for c in cells)}"
        f" | invalid outputs {sum(c.invalid for c in cells)}"),
        "",
    ]
    for model in sorted({c.model for c in cells}):
        lines.append(text(model))
        lines.append(f"  {'Capability / run':<31} {'Progress':<29} {'Score':>7} {'Last 10':>7} {'N eval':>6}")
        items = [c for c in cells if c.model == model]
        for c in sorted(items, key=lambda x: (order.get(x.capability, 99), x.capability, x.run)):
            marker = {"DONE": "✓", "ACTIVE": "▶", "PARTIAL": "!", "QUEUED": "○"}[c.status]
            label = f"{marker} {text(c.capability):<28}"
            if color:
                tint = {"DONE": "32", "ACTIVE": "36", "PARTIAL": "31", "QUEUED": "90"}[c.status]
                label = f"\033[{tint}m{label}\033[0m"
            n = "?" if c.planned is None else str(c.planned)
            lines.append(f"  {label} {bar(c.done,c.planned)} {c.done:>3}/{n:<3} "
                         f"{pct(c.score):>7} {pct(c.recent):>7} {c.evaluated:>6}")
            lines.append(f"    {text(c.run)} | {text(c.metric.get('name') or 'metric unavailable')} | {c.status}")
            if c.warning:
                lines.append("    ! unreadable evidence record")
        lines.append("")
    if active:
        for c in sorted(active, key=lambda x: x.last or 0, reverse=True):
            age = duration(now-c.last) if c.last is not None else "--"
            lines.append(f"ACTIVE {text(c.model)} / {text(c.capability)}")
            lines.append(f"  {text(c.stage)} | case {text(c.case or '--')} | ETA {duration(c.eta)} | last event {age} ago")
    else:
        lines.append("No active capability (waiting, finished or interrupted).")
    lines += ["", "Scores = latest completed evaluations, last 10 = recent evaluation order.",
              "Technical failures excluded from scores; execution progress includes them.",
              "Only announced runs counted unless expected capabilities were specified.",
              "Ctrl+C closes the monitor only."]
    return "\n".join(lines)


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--campaign", help="Run group; defaults to most recently updated campaign.")
    parser.add_argument("--profile", help="Profile; defaults to most recently updated profile.")
    parser.add_argument("--results-root", type=Path, help="Results directory (runs/ and scratch/).")
    parser.add_argument("--run-dir", type=Path, action="append", default=[],
                        help="Watch a custom evidence directory; repeat for multiple runs.")
    parser.add_argument("--full-suite", action="store_true", help="Expect every capability in the selected suite.")
    parser.add_argument("--expect-capabilities", help="Comma-separated future capability IDs.")
    parser.add_argument("--interval", type=float, default=3)
    parser.add_argument("--once", action="store_true", help="Print one snapshot and exit.")
    parser.add_argument("--verbose", action="store_true",
                        help="Follow private prompt/reasoning/answer transcript from --live-stream runs.")


def watch_verbose(args: argparse.Namespace, root: Path, specs: dict) -> int:
    from .live_transcript import TranscriptFollower

    follower = TranscriptFollower()
    campaign, profile = args.campaign, args.profile
    selected: list[RunInfo] = []
    next_scan = 0.0
    notified = False
    print("MCB LIVE TRANSCRIPT | prompts, reasoning, responses and evaluation", flush=True)
    print("Local only. Ctrl+C closes the monitor; benchmark continues.\n", flush=True)
    try:
        while True:
            now = time.monotonic()
            if now >= next_scan:
                infos = discover(args.results_root or root / "results", args.run_dir)
                candidates = [i for i in infos if (not campaign or i.campaign == campaign)
                              and (not profile or i.profile == profile)
                              and (not i.capabilities or bool(set(i.capabilities) & set(specs)))]
                latest = max(candidates, key=lambda i: i.modified, default=None)
                if latest:
                    campaign, profile = campaign or latest.campaign, profile or latest.profile
                selected = [i for i in candidates if i.campaign == campaign and i.profile == profile]
                next_scan = now + args.interval
            available = False
            for info in sorted(selected, key=lambda i: i.modified):
                available = follower.poll(info.path) or available
            if not available and not notified:
                print("Waiting for private trace. Start a new run with --live-stream; "
                      "existing non-streaming inference cannot be streamed retroactively.", flush=True)
                notified = True
            if args.once:
                return 0
            time.sleep(0.2)
    except KeyboardInterrupt:
        print("\nTranscript closed; benchmark not interrupted.")
        return 0


def watch(args: argparse.Namespace, root: Path) -> int:
    if not 1 <= args.interval <= 300:
        raise SystemExit("--interval must be between 1 and 300 seconds")
    suite_name = getattr(args, "suite", "core")
    advanced = suite_name != "core"
    suite = yaml.safe_load((root / (f"suite-{suite_name}.yaml" if advanced else "suite.yaml")).read_text())["suite"]
    specs = suite["capabilities"]
    if getattr(args, "verbose", False):
        return watch_verbose(args, root, specs)
    expected = list(specs if advanced else CORE_CAPS) if args.full_suite else []
    if args.expect_capabilities:
        expected += [c.strip() for c in args.expect_capabilities.split(",") if c.strip()]
    expected = list(dict.fromkeys(expected))
    if set(expected) - set(specs):
        raise SystemExit(f"Unknown capabilities: {', '.join(sorted(set(expected)-set(specs)))}")
    campaign, profile = args.campaign, args.profile
    tty = sys.stdout.isatty()
    try:
        while True:
            results_root = args.results_root or root / "results"
            infos = discover(results_root, args.run_dir)
            qualifications = [
                q for q in discover_qualifications(results_root)
                if (not campaign or q[1]["campaign"] == campaign)
                and (not profile or profile == "smoke")
            ] if suite_name == "advanced" and not args.run_dir else []
            candidates = [i for i in infos if (not campaign or i.campaign == campaign)
                          and (not profile or i.profile == profile)
                          and (not i.capabilities or bool(set(i.capabilities) & set(specs)))]
            latest = max(candidates, key=lambda i: i.modified, default=None)
            qualification = max(qualifications, key=lambda q: q[2], default=None)
            if qualification is not None and (latest is None or qualification[2] >= latest.modified):
                campaign, profile = campaign or qualification[1]["campaign"], profile or "smoke"
            elif latest is not None:
                campaign, profile = campaign or latest.campaign, profile or latest.profile
            qualification = next((q for q in qualifications if q[1]["campaign"] == campaign and profile == "smoke"), None)
            candidates = [i for i in candidates if i.campaign == campaign and i.profile == profile]
            if candidates:
                selected = [i for i in candidates if i.campaign == campaign and i.profile == profile]
                now = time.time()
                cells, starts = [], []
                for info in selected:
                    fresh, start = snapshot_run(info, specs, str(suite.get("version", "")), now)
                    cells.extend(fresh)
                    if start is not None:
                        starts.append(start)
                cells.extend(expected_rows(cells, {c.model for c in cells}, expected, specs, profile))
                view = render(cells, campaign, profile, now, min(starts) if starts else None, color=tty)
            else:
                view = f"MCB LIVE | Waiting for matching run evidence ({campaign or 'latest campaign'})"
            if qualification is not None:
                path, state, _ = qualification
                header = f"MCB LIVE | {text(campaign)} | {text(profile)}"
                qualification_view = render_qualification(path, state)
                if candidates:
                    view = header + "\n" + qualification_view + "\n\n" + view.split("\n", 1)[1]
                else:
                    view = header + "\n" + qualification_view + "\n\nWaiting for benchmark run evidence."
                    view += "\nCtrl+C closes the monitor only."
            if tty and not args.once:
                print("\033[2J\033[H" + view, flush=True)
            else:
                print(view, flush=True)
            if args.once or not tty:
                return 0
            time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\nMonitor closed; benchmark not interrupted.")
        return 0
