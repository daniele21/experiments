#!/usr/bin/env python3
"""Read-only live Qwen3.5 campaign progress from persisted MCB events.

No dependency on MCB, no model calls, no runner, no modification of evidence.
Expected counts are configured upper bounds for the pinned five-capability suite.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import sys
import time
from dataclasses import dataclass, field

CAPS = ("intent-classification", "oos-calibration", "structured-output",
        "qa-abstention", "mathematical-reasoning")
LABELS = ("Intent classification", "OOS calibration", "Structured output",
          "QA / abstention", "Mathematical reasoning")
COUNTS = {"smoke": (77, 80, 12, 12, 12), "core": (154, 154, 60, 60, 40)}
FINALS = {"case.completed", "case.failed", "case.skipped"}
STAGES = {"run.started": "Starting", "model.prepare.started": "Loading model",
          "model.prepare.completed": "Model ready", "capability.loading.started": "Loading dataset",
          "capability.started": "Running", "case.started": "Preparing case",
          "inference.started": "Generating response", "inference.completed": "Response received",
          "evaluation.started": "Evaluating", "evaluation.completed": "Evaluated",
          "case.completed": "Case recorded", "case.failed": "Case failed",
          "case.skipped": "Resuming", "capability.completed": "Task complete",
          "capability.aborted": "Task aborted", "model.release.started": "Releasing model",
          "capability.aggregated": "Aggregating", "run.completed": "Run ended"}

def stamp(value):
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except (ValueError, TypeError, AttributeError):
        return None

def duration(seconds):
    if seconds is None:
        return "--:--:--"
    n = max(0, int(seconds))
    return f"{n//3600:02d}:{n//60%60:02d}:{n%60:02d}"

def bar(done, total, width=18):
    frac = min(1, max(0, done/total)) if total else 0
    n = int(frac*width)
    return "[" + "#"*n + "-"*(width-n) + f"] {done}/{total} {frac:.0%}"

def clean(value, limit=70):
    return "".join(c for c in str(value) if c.isprintable())[:limit]

def read_events(path):
    """Ignore only a partially written final line; never hide other corrupt records."""
    if not path.is_file():
        return [], None
    with path.open("rb") as f:
        data = f.read()
    rows = data.splitlines(keepends=True)
    records = []
    warning = None
    for i, row in enumerate(rows):
        if not row.endswith(b"\n") and i == len(rows)-1:
            break
        try:
            event = json.loads(row)
            if isinstance(event, dict):
                records.append(event)
            else:
                warning = "Non-object event record"
        except (ValueError, UnicodeError):
            warning = "Unreadable event record"
    return records, warning

@dataclass
class Arm:
    label: str
    expected: dict[str, int]
    counts: dict[str, int] = field(default_factory=dict)
    outcomes: dict[tuple[str, str], tuple[str, bool]] = field(default_factory=dict)
    times: dict[tuple[str, str], float] = field(default_factory=dict)
    started_cases: dict[tuple[str, str], float] = field(default_factory=dict)
    finished_caps: set[str] = field(default_factory=set)
    active_cap: str = ""
    stage: str = "Queued"
    started: float | None = None
    ended: float | None = None
    last: float | None = None
    active_since: float | None = None
    active_case: str = ""
    errors: int = 0
    warning: str | None = None
    end_failed: bool = False

    @property
    def planned(self):
        return sum(self.counts.get(c, n) for c,n in self.expected.items())

    @property
    def done(self):
        return len(self.outcomes)

    @property
    def invalid(self):
        return sum(invalid for _, invalid in self.outcomes.values())

    @property
    def failed(self):
        return sum(kind=="case.failed" for kind,_ in self.outcomes.values())

    @property
    def resumed(self):
        return sum(kind=="case.skipped" for kind,_ in self.outcomes.values())

    @property
    def state(self):
        if self.ended is not None:
            return "PARTIAL" if self.end_failed or self.errors or self.done != self.planned else "DONE"
        if self.started is not None:
            return "ACTIVE"
        return "QUEUED"

    def count(self, cap):
        return sum(c==cap for c,_ in self.outcomes)

    def eta(self, now):
        """Estimate ONLY current capability using its completed measured cases."""
        cap = self.active_cap
        if not cap or self.state!="ACTIVE" or cap not in self.counts:
            return None
        remaining = max(0,self.counts[cap]-self.count(cap))
        if not remaining:
            return 0
        measured = [v for (c,_),v in self.times.items() if c==cap]
        if len(measured)<3:
            return None
        estimate = sum(measured)/len(measured)*remaining
        if self.active_since is not None:
            estimate -= max(0,now-self.active_since)
        return max(0,estimate) if estimate>0 else None

def summarize(label, expected, events, warning=None):
    arm=Arm(label,dict(expected),warning=warning)
    seen=set()
    for e in events:
        eid=e.get("event_id")
        if eid and eid in seen:
            continue
        if eid:
            seen.add(eid)
        kind=e.get("event_type") or e.get("event")
        meta=e.get("metadata") or {}
        if not isinstance(meta,dict):
            meta={}
        cap=e.get("capability_id") or meta.get("capability_id") or ""
        cid=e.get("case_id") or meta.get("case_id")
        if not cid:
            cid=e.get("sample_id") or meta.get("sample_id")
        key=(cap,str(cid)) if cap and cid else None
        ts=stamp(e.get("timestamp_utc"))
        if ts is not None:
            if arm.started is None:
                arm.started=ts
            arm.last=ts
        if kind in STAGES:
            arm.stage=STAGES[kind]
        if cap in expected:
            arm.active_cap=cap
        if kind=="capability.started" and cap in expected:
            n=meta.get("planned_cases")
            if type(n) is int and n>=0:
                arm.counts[cap]=n
        if kind=="case.started" and key and ts is not None:
            arm.started_cases[key]=ts
            arm.active_since=ts
            arm.active_case=clean(e.get("sample_id") or meta.get("sample_id") or cid)
        if kind in FINALS and key and cap in expected:
            old=arm.outcomes.get(key)
            if kind=="case.skipped" and old is not None:
                continue
            invalid=meta.get("valid") is False
            if kind=="case.skipped" and meta.get("previous_status")=="failed":
                arm.errors+=1
            arm.outcomes[key]=(kind,invalid)
            begin=arm.started_cases.pop(key,None)
            if kind!="case.skipped" and begin is not None and ts is not None and ts>=begin:
                arm.times[key]=ts-begin
            arm.active_since=None
            arm.active_case=""
        if kind=="capability.completed":
            arm.finished_caps.add(cap)
        if kind in {"model.prepare.failed","model.release.failed","capability.failed","capability.aborted"}:
            arm.errors+=1
            arm.stage=STAGES.get(kind, "Infrastructure failure")
        if kind=="run.completed":
            arm.ended=ts if ts is not None else arm.last
            arm.end_failed=bool(meta.get("failed_cases") or meta.get("model_failures") or arm.failed)
    return arm

def read_status(session):
    try:
        data=json.loads((session/"status.json").read_text())
        return data if isinstance(data,dict) else {}
    except (OSError,ValueError):
        return {}

def snapshot(session, profile, sizes, campaign=None):
    mcb=session/"source/experiments/experiments/model-capability-benchmark"
    if not mcb.is_dir():
        mcb=session
    campaign=campaign or "qwen35-local-"+session.name
    folder="scratch" if profile=="smoke" else "runs"
    expected=dict(zip(CAPS,COUNTS[profile]))
    arms=[]
    for size in sizes:
        for mode in ("off","on"):
            rid=f"{campaign}-korgis-qwen35-{size.replace('.','p')}b-{mode}-{profile}"
            events,warning=read_events(mcb/"results"/folder/rid/"events.jsonl")
            arms.append(summarize(f"Qwen 3.5 {size}B / {mode.upper()}",expected,events,warning))
    return arms,read_status(session),campaign

def render(arms, status, campaign, profile, now=None):
    now=time.time() if now is None else now
    total=sum(a.planned for a in arms)
    done=sum(a.done for a in arms)
    finished=sum(a.state=="DONE" for a in arms)
    starts=[a.started for a in arms if a.started is not None]
    terminal_state=clean(status.get("state","No session status"))
    active=[(i,a) for i,a in enumerate(arms,1) if a.state=="ACTIVE"]
    rows=[f"MCB  /  QWEN 3.5  /  {profile.upper()}",
          f"Campaign: {clean(campaign)}",
          f"Session:  {terminal_state}",
          "",
          f"CAMPAIGN  {bar(done,total,24)} cases (configured plan)",
          f"Arms ended: {sum(a.ended is not None for a in arms)}/{len(arms)} | complete: {finished} | elapsed {duration(now-min(starts) if starts else None)}",
          f"Errors: {sum(a.failed+a.errors for a in arms)} | invalid: {sum(a.invalid for a in arms)} | resumed: {sum(a.resumed for a in arms)}",
          "",
          "CONFIGURATIONS"]
    for i,a in enumerate(arms,1):
        state=a.state
        if state=="ACTIVE" and terminal_state.startswith(("FAILED","ABORTED","BLOCKED")):
            state="STOPPED"
        rows.append(f"{i:>2}. {a.label:<21} {state:<8} {bar(a.done,a.planned,12)}")
        if a.warning:
            rows.append("    Evidence warning: "+a.warning)
    for i,a in active:
        rows.extend(["",f"CURRENT ARM {i}/{len(arms)}  {a.label}",
                     f"Stage: {a.stage}  |  elapsed {duration(now-a.started if a.started else None)}"])
        for cap,label in zip(CAPS,LABELS):
            marker=">" if cap==a.active_cap else ("+" if cap in a.finished_caps else " ")
            rows.append(f"{marker} {label:<23} {bar(a.count(cap),a.counts.get(cap,a.expected[cap]),14)}")
        if a.active_case:
            rows.append(f"Case: {a.active_case}  |  running {duration(now-a.active_since if a.active_since is not None else None)}")
        rows.append(f"Current task ETA: {duration(a.eta(now))} (estimate after 3 measured cases)")
        rows.append(f"Last event: {duration(now-a.last if a.last else None)} ago")
    if not active:
        rows.extend(["","Waiting for events, or no active arm. Check session status above."])
    rows.extend(["","Progress measures execution, not accuracy. DONE is not publication approval.",
                 "Ctrl+C closes this viewer only; benchmarks keep running."])
    return "\n".join(rows)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session",type=Path,help="Local session directory, or MCB root with --campaign")
    parser.add_argument("--profile",choices=COUNTS,default="smoke")
    parser.add_argument("--sizes",nargs="+",choices=("0.8","2","4","9"),default=["4","9"])
    parser.add_argument("--campaign")
    parser.add_argument("--interval",type=float,default=3)
    parser.add_argument("--once",action="store_true")
    args=parser.parse_args()
    if not args.session.is_dir():
        parser.error("session directory not found")
    if args.interval<1:
        parser.error("interval must be at least one second")
    tty=sys.stdout.isatty()
    try:
        while True:
            arms,status,campaign=snapshot(args.session,args.profile,args.sizes,args.campaign)
            view=render(arms,status,campaign,args.profile)
            if tty and not args.once:
                width=max(20,shutil.get_terminal_size().columns-1)
                view="\n".join(row[:width] for row in view.splitlines())
                print("\033[H\033[2J"+view,flush=True)
            else:
                print(view,flush=True)
            if args.once or not tty:
                break
            time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\nViewer closed; no benchmark was stopped.")
    return 0

if __name__=="__main__":
    raise SystemExit(main())
