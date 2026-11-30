import pytest

from imagegen_bench.timing_checkpoint import load_timing_checkpoint, save_timing_checkpoint


def test_resume_preserves_completed_trials(tmp_path):
    path = tmp_path / "timings.jsonl"
    header = {"type": "header", "planned": 2}
    jobs = [("c", "a", 0), ("c", "b", 0)]
    first = {"type": "trial", "case": "c", "pipeline_id": "a", "repeat": 0, "valid": False}
    save_timing_checkpoint(path, header, [first])
    assert load_timing_checkpoint(path, header, jobs, resume=True) == [first]
    with pytest.raises(FileExistsError):
        load_timing_checkpoint(path, header, jobs, resume=False)
    with pytest.raises(ValueError, match="configuration mismatch"):
        load_timing_checkpoint(path, {**header, "planned": 3}, jobs, resume=True)
    with pytest.raises(ValueError, match="execution order"):
        load_timing_checkpoint(path, header, list(reversed(jobs)), resume=True)


def test_timing_completion_record(tmp_path):
    path = tmp_path / "timings.jsonl"
    header = {"type": "header", "planned": 1}
    jobs = [("c", "a", 0)]
    row = {"type": "trial", "case": "c", "pipeline_id": "a", "repeat": 0}
    save_timing_checkpoint(path, header, [row], complete=True)
    assert load_timing_checkpoint(path, header, jobs, resume=True) == [row]
    with pytest.raises(ValueError, match="completion"):
        load_timing_checkpoint(path, header, [*jobs, ("c", "b", 0)], resume=True)
