"""Atomic independent timing checkpoints; preserve completed trials and failures."""
from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from typing import Any


def trial_key(row: dict) -> tuple[str, str, int]:
    return row["case"], row["pipeline_id"], row["repeat"]


def load_timing_checkpoint(
    path: Path, header: dict, jobs: list[tuple[str, str, int]], *, resume: bool,
) -> list[dict]:
    if not path.exists():
        if resume:
            raise ValueError("no timing checkpoint to resume")
        return []
    if not resume:
        raise FileExistsError("timing checkpoint exists; use --resume")
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    if not rows or rows[0] != header:
        raise ValueError("timing checkpoint configuration mismatch")
    complete = rows[-1].get("type") == "complete"
    trials = rows[1:-1] if complete else rows[1:]
    if any(row.get("type") != "trial" for row in trials):
        raise ValueError("invalid trial checkpoint record")
    keys = [trial_key(row) for row in trials]
    if keys != jobs[:len(keys)]:
        raise ValueError("timing checkpoint does not match planned execution order")
    if complete and (len(trials) != len(jobs) or rows[-1]["trials"] != len(jobs)):
        raise ValueError("invalid completion record")
    return trials


def save_timing_checkpoint(
    path: Path, header: dict, trials: list[dict], *, complete: bool = False,
) -> None:
    fd, name = tempfile.mkstemp(prefix=".timing-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            records: list[dict[str, Any]] = [header, *trials]
            if complete:
                records.append({"type": "complete", "trials": len(trials)})
            for row in records:
                handle.write(json.dumps(row, allow_nan=False) + "\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)
