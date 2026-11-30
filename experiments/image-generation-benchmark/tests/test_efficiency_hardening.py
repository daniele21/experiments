import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace

import pytest

from imagegen_bench.checkpoint import atomic_csv, plan_digest, restore_rows
from imagegen_bench.executive import aggregate
from imagegen_bench.efficiency_evidence import prepare_review


@dataclass
class FakePlan:
    models: list
    prompts: list
    outputs_per_prompt: int = 1


def test_checkpoint_retains_success_and_failure(tmp_path):
    image = pytest.importorskip("PIL.Image")
    run = tmp_path / "run"
    run.mkdir()
    path = run / "a.png"
    image.new("RGB", (4, 4)).save(path)
    model = SimpleNamespace(
        model_key="base", generation={}, benchmark_mapping={"target_size": 4},
        base_model_key=None,
    )
    plan = FakePlan([model], [SimpleNamespace(prompt_id="p", prompt="Prompt", category="cat")])
    (run / "efficiency-plan.sha256").write_text(plan_digest(plan))
    row = {
        "run_id": "run", "model_key": "base", "prompt_id": "p", "sample_index": 0,
        "prompt": "Prompt", "category": "cat", "generation_config": "{}",
        "valid": True, "artifact_path": "a.png", "artifact_id": "a",
        "artifact_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "provider_metadata": "{}", "error_message": "",
    }
    atomic_csv(run / "evidence.csv", [row])
    rows, artifacts, failures = restore_rows(run, plan)
    assert rows[0]["valid"] and artifacts[("base", "p", 0)].width == 4
    assert not failures
    path.write_bytes(b"bad")
    with pytest.raises(ValueError, match="hash mismatch"):
        restore_rows(run, plan)
    atomic_csv(run / "evidence.csv", [{**row, "valid": False, "error_message": "failed"}])
    rows, artifacts, failures = restore_rows(run, plan)
    assert not rows[0]["valid"] and not artifacts
    assert failures[("base", "p", 0)] == "failed"


def test_category_failure_gallery_keeps_same_source_pair(tmp_path: Path):
    cases = {}
    for category in ("texture", "text"):
        cases[category] = [
            {"pipeline_id": key, "generator": "flux", "treatment": treatment,
             "native_size": 1024, "final_candidate": True,
             "artifact_id": category + key, "source_sha256": category,
             "valid": True, "actual_size": [1024, 1024],
             "category": category, "prompt": category}
            for key, treatment in (("native", "native"), ("sr", "kandinsky"))
        ]
    schedule = prepare_review(cases)
    votes = [
        {"pair_id": p["pair_id"], "criterion": "visual_quality",
         "choice": "a" if p["pipeline_a"] == "native" else "b"}
        for p in schedule["pairs"] if p["case_id"] == "text"
    ]
    report = aggregate(cases, schedule, [
        {"reviewer": "r", "schedule_hash": schedule["schedule_hash"], "votes": votes},
    ], tmp_path / "missing.jsonl", "native")
    assert report["categories"]["texture"]["criteria"]["visual_quality"]["failures"] == []
    result = report["categories"]["text"]["criteria"]["visual_quality"]
    assert result["failures"][0]["sr_artifact_id"] == "textsr"
    assert result["frontier"] == []
