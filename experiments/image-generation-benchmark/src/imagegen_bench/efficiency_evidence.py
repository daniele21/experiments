"""Read verified efficiency evidence and prepare a lineage-aware review."""
from __future__ import annotations

import csv
import hashlib
import json
from collections import defaultdict
from pathlib import Path
from typing import Any

from imagegen_bench.quality_scoring import build_schedule


def digest_json(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def read_cases(run_dir: Path) -> dict[str, list[dict[str, Any]]]:
    from PIL import Image

    root = run_dir.resolve()
    manifest = json.loads((root / "manifest.json").read_text())
    mapping = manifest["parameters"]["benchmark_mapping"]
    with (root / "evidence.csv").open(newline="") as handle:
        rows = list(csv.DictReader(handle))
    cases: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        key = row["model_key"]
        spec = mapping.get(key, {})
        if not spec.get("efficiency"):
            continue
        case_id = json.dumps([row["prompt_id"], int(row["sample_index"] or 0)])
        valid = row["valid"].lower() == "true"
        path = (root / row["artifact_path"]).resolve() if row["artifact_path"] else None
        actual = None
        if valid:
            if path is None or not path.is_relative_to(root) or not path.is_file():
                raise ValueError(f"missing or unsafe artifact: {key}")
            if hashlib.sha256(path.read_bytes()).hexdigest() != row["artifact_sha256"]:
                raise ValueError(f"artifact hash mismatch: {key}")
            with Image.open(path) as image:
                image.load()
                actual = list(image.size)
            target = int(spec["target_size"])
            if actual != [target, target]:
                raise ValueError(f"unexpected decoded size: {key}")
        metadata = json.loads(row.get("provider_metadata") or "{}")
        cases[case_id].append({
            "pipeline_id": key, "generator": key.split("-")[1],
            "treatment": spec["treatment"], "native_size": spec["native_size"],
            "final_candidate": spec["final_candidate"],
            "artifact_id": row["artifact_id"], "artifact_sha256": row["artifact_sha256"],
            "artifact_path": row["artifact_path"], "actual_size": actual,
            "valid": valid, "category": row["category"], "prompt": row["prompt"],
            "source_key": spec.get("base_model"),
            "source_artifact_id": (
                metadata.get("kandinsky_imagesr", {}).get("source_artifact_id")
                or metadata.get("interpolation", {}).get("source_artifact_id")
            ),
            "source_sha256": None,
        })
    for case_id, records in cases.items():
        by_key = {r["pipeline_id"]: r for r in records}
        if len(by_key) != len(records):
            raise ValueError(f"duplicate pipeline: {case_id}")
        for row in records:
            if not row["valid"]:
                continue
            if row["treatment"] == "native":
                row["source_sha256"] = row["artifact_sha256"]
                continue
            source = by_key.get(row["source_key"])
            if (not source or not source["valid"] or not row["source_artifact_id"]
                    or row["source_artifact_id"] != source["artifact_id"]):
                raise ValueError(f"unverified treatment lineage: {row['pipeline_id']}")
            row["source_sha256"] = source["artifact_sha256"]
    if not cases:
        raise ValueError("not an efficiency run")
    params = manifest["parameters"]
    expected_cases = {json.dumps([prompt, sample]) for prompt in params["prompt_ids"]
                      for sample in range(params["outputs_per_prompt"])}
    expected_arms = {k for k in manifest["requested_models"]["model_keys"]
                     if mapping.get(k, {}).get("efficiency")}
    if set(cases) != expected_cases or any(
        {r["pipeline_id"] for r in records} != expected_arms for records in cases.values()
    ):
        raise ValueError("incomplete efficiency evidence; expected every planned case and arm")
    return dict(cases)


def prepare_review(cases: dict[str, list[dict[str, Any]]], seed: int = 42) -> dict[str, Any]:
    pairs = build_schedule(cases, seed)
    return {
        "version": 1, "seed": seed, "evidence_hash": digest_json(cases),
        "pairs": pairs, "schedule_hash": digest_json(pairs),
    }


def ingest_votes(
    schedule: dict[str, Any], submissions: list[dict[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    pairs = {p["pair_id"]: p for p in schedule["pairs"]}
    seen: set[tuple[str, str, str]] = set()
    by_criterion: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for submission in submissions:
        if submission["schedule_hash"] != schedule["schedule_hash"]:
            raise ValueError("vote schedule hash mismatch")
        reviewer = submission["reviewer"].strip()
        if not reviewer:
            raise ValueError("reviewer ID required")
        for vote in submission["votes"]:
            pair = pairs[vote["pair_id"]]
            criterion, choice = vote["criterion"], vote["choice"]
            if criterion not in pair["criteria"] or choice not in ("a", "b", "tie", "skip"):
                raise ValueError("invalid criterion or choice")
            key = (reviewer, pair["pair_id"], criterion)
            if key in seen:
                raise ValueError(f"duplicate vote: {key}")
            seen.add(key)
            by_criterion[criterion].append({
                "a": pair["pipeline_a"], "b": pair["pipeline_b"], "choice": choice,
                "case": pair["case_id"], "reviewer": reviewer,
            })
    return dict(by_criterion)
