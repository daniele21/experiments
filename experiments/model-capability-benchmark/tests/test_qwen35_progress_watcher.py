from pathlib import Path
import importlib.util
import json
import sys
from datetime import datetime, timezone

P=Path(__file__).resolve().parents[1]/"scripts/watch_qwen35_progress.py"
spec=importlib.util.spec_from_file_location("watch_qwen35_progress",P)
m=importlib.util.module_from_spec(spec)
sys.modules[spec.name]=m
spec.loader.exec_module(m)

def ev(kind, n, cap="", case=None, **meta):
    return {"event_type":kind,"event_id":f"{kind}-{n}-{case}",
            "timestamp_utc":datetime.fromtimestamp(n,tz=timezone.utc).isoformat(),
            "capability_id":cap,"case_id":case,"metadata":meta}

def test_live_case_counts_and_eta_are_capability_scoped():
    cap=m.CAPS[0]
    rows=[ev("run.started",0),ev("capability.started",1,cap,planned_cases=5)]
    for i in range(3):
        rows += [ev("case.started",2+i*10,cap,str(i)),ev("case.completed",12+i*10,cap,str(i),valid=i!=1)]
    rows += [ev("case.started",32,cap,"4"),ev("inference.started",33,cap,"4")]
    a=m.summarize("4B OFF",dict(zip(m.CAPS,m.COUNTS["smoke"])),rows)
    assert a.done==3 and a.invalid==1 and a.failed==0
    assert a.planned==121
    assert a.eta(37)==15
    assert a.state=="ACTIVE"
    assert "Current task ETA: 00:00:15" in m.render([a],{},"test","smoke",now=37)

def test_partial_or_failed_run_is_not_complete():
    cap=m.CAPS[0]
    a=m.summarize("4B ON",{cap:2},[ev("run.started",1),ev("capability.started",2,cap,planned_cases=2),ev("case.failed",3,cap,"a"),ev("run.completed",4,failed_cases=1)])
    assert a.state=="PARTIAL" and a.done==1 and a.failed==1

def test_duplicate_events_and_resume_do_not_inflate_progress():
    cap=m.CAPS[0]
    e=ev("case.completed",3,cap,"a")
    a=m.summarize("4B OFF",{cap:2},[ev("run.started",1),e,e,ev("case.skipped",4,cap,"a")])
    assert a.done==1 and a.resumed==0

def test_read_only_watcher_handles_partial_tail(tmp_path):
    p=tmp_path/"events.jsonl"
    original=json.dumps(ev("run.started",1))+"\n"+'{"event":'
    p.write_text(original)
    rows,warning=m.read_events(p)
    assert len(rows)==1 and warning is None
    assert p.read_text()==original

def test_full_campaign_plan_and_queued_arms(tmp_path):
    arms,status,campaign=m.snapshot(tmp_path,"smoke",["4","9"])
    assert len(arms)==4 and sum(a.planned for a in arms)==772
    assert all(a.state=="QUEUED" for a in arms)
    view=m.render(arms,status,campaign,"smoke")
    assert "0/772 0%" in view and "9B / ON" in view
