import argparse
import contextlib
import io
import json
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path

from model_capability_bench.live_monitor import (
    RunInfo,
    add_arguments,
    discover,
    expected_rows,
    metric_score,
    read_jsonl,
    render,
    snapshot_run,
    watch,
)


def event(kind, t, **metadata):
    return {"event_type": kind, "timestamp_utc": datetime.fromtimestamp(t, UTC).isoformat(),
            "metadata": metadata}


def write(path, rows):
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))


SPECS = {
    "foo": {"benchmark": {"core": {"max_cases": 4}}, "metrics": [
        {"name": "accuracy", "source": "task_metric", "reducer": "mean", "primary": True}]},
    "bar": {"benchmark": {"core": {"datasets": {"a": 2, "b": 3}}}, "metrics": [
        {"name": "oos_detection_rate", "source": "evaluation", "reducer": "oos_detection",
         "primary": True, "options": {"oos_label": "other"}}]},
}


class LiveMonitorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.run = self.root / "runs" / "nonstandard-run-name"
        self.run.mkdir(parents=True)
        self.info = RunInfo(self.run, "campaign", "core", ("m1", "m2"), ("foo",), "3", 1)

    def test_latest_attempts_and_models_remain_separate(self):
        header = event("run.started", 1, run_group="campaign", profile="core",
                       model_keys=["m1", "m2"], capability_ids=["foo"], suite_version="3")
        events = [header, event("capability.started", 2, model_key="m1", capability_id="foo",
                                planned_cases=4)]
        states, evaluations = [], []
        for model, cid, attempt, status, value, valid in [
            ("m1", "a", 1, "completed", 0, False),
            ("m1", "a", 2, "completed", 1, True),
            ("m1", "b", 1, "completed", 0, False),
            ("m1", "c", 1, "completed", 1, True),
            ("m1", "c", 2, "failed", None, False),
            ("m2", "d", 1, "completed", 1, True),
        ]:
            metadata = {"model_key": model, "capability_id": "foo"}
            states.append({"case_id": cid, "attempt": attempt, "status": status, "metadata": metadata})
            if value is not None:
                evaluations.append({"case_id": cid, "attempt": attempt, "metadata": metadata,
                                    "record": {"valid": valid, "metrics": [{"name": "accuracy", "value": value}]}})
        write(self.run / "events.jsonl", events)
        write(self.run / "state.jsonl", states)
        write(self.run / "evaluation.jsonl", evaluations)
        previous = (self.run / "evaluation.jsonl").read_bytes()
        rows, _ = snapshot_run(self.info, SPECS, "3", 10)
        a,b = rows
        self.assertEqual((a.completed, a.failed, a.evaluated, a.invalid), (2,1,2,1))
        self.assertEqual(a.score, .5)
        self.assertEqual(b.score, 1)
        self.assertEqual(a.status, "ACTIVE")
        self.assertEqual(a.planned, 4)
        self.assertEqual((self.run / "evaluation.jsonl").read_bytes(), previous)
        self.assertEqual(discover(self.root, [])[0].campaign, "campaign")
        self.assertIn("3/4", render([a], "campaign", "core", 10, 1))

    def test_partial_run_not_done_and_resume_resets_end(self):
        header = event("run.started", 1)
        cap = event("capability.started", 2, model_key="m1", capability_id="foo", planned_cases=4)
        write(self.run / "events.jsonl", [header,cap,event("run.completed",3)])
        rows, _ = snapshot_run(self.info, SPECS, "3", 10)
        self.assertEqual(rows[0].status, "PARTIAL")
        write(self.run / "events.jsonl", [header,cap,event("run.completed",3),
                                          event("run.started",4),cap])
        rows, _ = snapshot_run(self.info, SPECS, "3", 10)
        self.assertEqual(rows[0].status, "ACTIVE")

    def test_oos_matches_canonical_reducer_and_no_fake_scores(self):
        metric = SPECS["bar"]["metrics"][0]
        self.assertEqual(metric_score([{"expected":"other","prediction":"other"},
                                       {"expected":"foo","prediction":"other"},
                                       {"expected":"foo","prediction":"bar"}], metric), 2/3)
        self.assertIsNone(metric_score([], metric))
        self.assertIsNone(metric_score([{}], {"reducer":"unknown"}))

    def test_incomplete_jsonl_tail_and_corrupt_line(self):
        path = self.run / "events.jsonl"
        path.write_text('{"a":1}\nnotjson\n{"a":')
        rows, warning = read_jsonl(path)
        self.assertEqual(rows, [{"a":1}])
        self.assertTrue(warning)

    def test_future_capabilities_are_explicit_and_provisional(self):
        rows = expected_rows([], {"m"}, ["bar"], SPECS, "core")
        self.assertEqual(rows[0].planned, 5)
        self.assertFalse(rows[0].exact_plan)
        self.assertIsNone(rows[0].score)
        self.assertIn("plan provisional", render(rows, "x", "core", 10, None))

    def test_suite_version_mismatch_is_not_scored(self):
        write(self.run / "events.jsonl", [event("run.started",1)])
        rows,_ = snapshot_run(self.info, SPECS, "99", 10)
        self.assertEqual(rows[0].metric, {})

    def test_once_auto_discovers_campaign_and_renders_score(self):
        (self.root / "suite.yaml").write_text(json.dumps({"suite": {"version": "3", "capabilities": SPECS}}))
        write(self.run / "events.jsonl", [
            event("run.started", 1, run_group="campaign", profile="core",
                  model_keys=["m1"], capability_ids=["foo"], suite_version="3"),
            event("capability.started", 2, model_key="m1", capability_id="foo", planned_cases=4),
        ])
        metadata = {"model_key": "m1", "capability_id": "foo"}
        write(self.run / "state.jsonl", [{"case_id": "a", "attempt": 1, "status": "completed", "metadata": metadata}])
        write(self.run / "evaluation.jsonl", [{"case_id": "a", "attempt": 1, "record": {
            "valid": True, "metrics": [{"name": "accuracy", "value": 1.0}]}}])
        parser = argparse.ArgumentParser()
        add_arguments(parser)
        args = parser.parse_args(["--once", "--results-root", str(self.root)])
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(watch(args, self.root), 0)
        self.assertIn("MCB LIVE | campaign | core", output.getvalue())
        self.assertIn("100.0%", output.getvalue())
        self.assertIn("1/4", output.getvalue())

    def test_qualification_only_then_benchmark_same_campaign(self):
        import os
        import time

        from model_capability_bench.qualification_monitor import MODEL

        (self.root / "suite-advanced.yaml").write_text(json.dumps({"suite": {"version": "3", "capabilities": SPECS}}))
        path = self.root / "scratch" / "qualification-campaign"
        path.mkdir(parents=True)
        now = time.time()
        (path / "qualification.progress.json").write_text(json.dumps({
            "schema_version": 1, "campaign": path.name, "suite": "advanced", "profile": "smoke",
            "model_key": MODEL, "phase": "validating", "pid": os.getpid(),
            "started_at": now, "updated_at": now, "budgets": [64], "points": [],
        }))
        parser = argparse.ArgumentParser()
        add_arguments(parser)
        args = parser.parse_args(["--once", "--results-root", str(self.root), "--campaign", path.name])
        args.suite = "advanced"
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            watch(args, self.root)
        self.assertIn("QUALIFICATION | Validating", output.getvalue())
        self.assertIn("0/2 probes", output.getvalue())
        write(self.run / "events.jsonl", [event("run.started", 1, run_group=path.name,
                                                  profile="smoke", model_keys=["m1"],
                                                  capability_ids=["foo"], suite_version="3")])
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            watch(args, self.root)
        self.assertIn("QUALIFICATION", output.getvalue())
        self.assertIn("Completed cases", output.getvalue())

    def test_eta_uses_three_completed_attempts(self):
        events = [event("run.started", 1),
                  event("capability.started", 2, model_key="m1", capability_id="foo", planned_cases=4)]
        states = []
        for i in range(3):
            meta = {"model_key":"m1","capability_id":"foo","case_id":str(i),"attempt":1}
            events += [event("case.started", 3+i*10, **meta),
                       event("case.completed", 13+i*10, **meta)]
            states.append({"case_id":str(i),"attempt":1,"status":"completed","metadata":meta})
        write(self.run / "events.jsonl", events)
        write(self.run / "state.jsonl", states)
        rows,_ = snapshot_run(self.info, SPECS, "3", 33)
        self.assertEqual(rows[0].eta, 10)


if __name__ == "__main__":
    unittest.main()
