from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

from model_capability_bench.analytics.publication import (
    _check_integrity,
    _push_snapshot,
    recover_runs,
)


def test_recover_requires_historical_manifest_hash(tmp_path):
    payload = b'{"run":{"run_id":"old"}}'
    prior = {"runs": {"old": {"run": {
        "manifest_checksum": hashlib.sha256(payload).hexdigest(),
    }}}}
    bad = tmp_path / "a"
    good = tmp_path / "b"
    for folder, contents in ((bad, payload + b" "), (good, payload)):
        folder.mkdir()
        (folder / "run_manifest.json").write_bytes(contents)
    assert recover_runs(prior, ["old"], [bad]) == {}
    assert recover_runs(prior, ["old"], [tmp_path]) == {"old": good}


def test_integrity_rejects_lost_samples():
    run = {"status": "COMPLETED", "manifest_checksum": "hash", "integrity_state": "VALID"}
    cell = {"model_signature": "m", "capability_id": "c", "benchmark_signature": "b",
            "sample_count": 10}
    prior = {"runs": {"r": {"run": run, "cells": [cell]}}}
    candidate = {"runs": {"r": {"run": run, "cells": [{**cell, "sample_count": 9}]}}}
    assert _check_integrity(prior, candidate) == ["r"]
    assert _check_integrity(prior, prior) == []


def test_push_snapshot_only_and_preserve_local_branch(tmp_path):
    def git(path, *args):
        return subprocess.check_output(["git", "-C", str(path), *args], text=True).strip()

    remote = tmp_path / "remote"
    remote.mkdir()
    git(remote, "init", "--bare", "--initial-branch=main")
    repo = tmp_path / "repo"
    repo.mkdir()
    git(repo, "init", "--initial-branch=main")
    git(repo, "config", "user.email", "test@example.com")
    git(repo, "config", "user.name", "Test")
    git(repo, "remote", "add", "origin", str(remote))
    relative = Path("dashboard-data.json")
    (repo / relative).write_text("{}")
    git(repo, "add", ".")
    git(repo, "commit", "-m", "base")
    git(repo, "push", "origin", "main")
    baseline = git(repo, "rev-parse", "HEAD")
    git(repo, "switch", "-c", "experiment")
    (repo / "local-only").write_text("do not publish")
    git(repo, "add", "local-only")
    candidate = tmp_path / "candidate.json"
    candidate.write_text(json.dumps({"new": 1}))
    commit = _push_snapshot(repo, baseline, relative, candidate)
    assert git(remote, "rev-parse", "main") == commit
    assert git(remote, "show", "main:dashboard-data.json") == '{"new": 1}'
    assert git(repo, "branch", "--show-current") == "experiment"
    assert git(repo, "rev-parse", "HEAD") == baseline
    assert git(repo, "diff", "--cached", "--name-only") == "local-only"
    assert (repo / relative).read_text() == "{}"
