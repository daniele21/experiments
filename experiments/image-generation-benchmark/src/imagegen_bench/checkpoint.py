"""Atomic row checkpoints for local efficiency runs."""
from __future__ import annotations

import csv
import hashlib
import json
import os
import tempfile
from dataclasses import asdict
from pathlib import Path
from typing import Any

from benchmark_core import OutputArtifact


def plan_digest(plan: Any) -> str:
    payload = json.dumps(asdict(plan), sort_keys=True, default=str)
    return hashlib.sha256(payload.encode()).hexdigest()


def row_key(row: dict) -> tuple[str, str, int]:
    return row["model_key"], row["prompt_id"], int(row["sample_index"])


def atomic_csv(path: Path, rows: list[dict]) -> None:
    fd, name = tempfile.mkstemp(prefix=".evidence-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def restore_rows(run_dir: Path, plan: Any) -> tuple[list[dict], dict, dict]:
    from PIL import Image

    if (run_dir / "efficiency-plan.sha256").read_text().strip() != plan_digest(plan):
        raise ValueError("resume plan mismatch")
    models = {m.model_key: m for m in plan.models}
    prompts = {p.prompt_id: p for p in plan.prompts}
    path = run_dir / "evidence.csv"
    rows: list[dict] = []
    artifacts = {}
    failures = {}
    seen = set()
    if not path.exists():
        return rows, artifacts, failures
    with path.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            key = row_key(row)
            model, prompt = models.get(key[0]), prompts.get(key[1])
            if (key in seen or model is None or prompt is None
                    or not 0 <= key[2] < plan.outputs_per_prompt
                    or row["run_id"] != run_dir.name or row["prompt"] != prompt.prompt
                    or row["category"] != prompt.category
                    or json.loads(row["generation_config"]) != dict(model.generation)):
                raise ValueError(f"invalid checkpoint row: {key}")
            seen.add(key)
            if row["valid"].lower() not in ("true", "false"):
                raise ValueError("invalid checkpoint validity")
            row["valid"] = row["valid"].lower() == "true"
            if row["valid"]:
                artifact_path = (run_dir / row["artifact_path"]).resolve()
                if not artifact_path.is_relative_to(run_dir.resolve()):
                    raise ValueError("artifact escapes run directory")
                data = artifact_path.read_bytes()
                if hashlib.sha256(data).hexdigest() != row["artifact_sha256"]:
                    raise ValueError(f"checkpoint hash mismatch: {key}")
                with Image.open(artifact_path) as image:
                    image.load()
                    size = int(model.benchmark_mapping["target_size"])
                    if image.size != (size, size):
                        raise ValueError(f"checkpoint size mismatch: {key}")
                    mime = Image.MIME[image.format]
                if model.base_model_key:
                    source = artifacts.get((model.base_model_key, key[1], key[2]))
                    metadata = json.loads(row["provider_metadata"])
                    source_id = (metadata.get("kandinsky_imagesr", {}).get("source_artifact_id")
                                 or metadata.get("interpolation", {}).get("source_artifact_id"))
                    if source is None or source_id != source.artifact_id:
                        raise ValueError(f"checkpoint source mismatch: {key}")
                artifacts[key] = OutputArtifact(
                    artifact_id=row["artifact_id"], media_type="image",
                    path=str(artifact_path), mime_type=mime, sha256=row["artifact_sha256"],
                    width=size, height=size, size_bytes=len(data),
                )
            else:
                failures[key] = row["error_message"] or "checkpointed failure"
            rows.append(row)
    return rows, artifacts, failures
