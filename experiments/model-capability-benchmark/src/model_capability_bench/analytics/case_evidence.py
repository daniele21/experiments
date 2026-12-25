"""Local-only, per-case evidence for error deep dives in the dashboard.

Joins every case of the aligned comparison cohort (the same cells the Insights views
analyse) with:

* the exact request the task built from the pinned dataset sample (system prompt and
  input), reconstructed offline from the dataset registry; and
* the model's recorded response (final content, reasoning, finish reason, error) and
  the evaluator verdict (expected, prediction, metrics) from the immutable run records.

The output lives under ``results/analytics/case-evidence`` which is git-ignored. It is
never merged into the public ``dashboard-data.json`` bundle: model outputs can contain
long reasoning traces and are not part of the reviewed public snapshot.
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

SCHEMA_VERSION = "1"
OUTPUT_LIMIT = 8000
REASONING_HEAD = 9000
REASONING_TAIL = 3000


def _mapping(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _text(value: Any) -> str:
    return value if isinstance(value, str) else ""


def clip(text: str | None, limit: int) -> tuple[str | None, int]:
    """Return text clipped to ``limit`` characters plus its original length."""
    if text is None:
        return None, 0
    if len(text) <= limit:
        return text, len(text)
    return text[:limit] + "\n… [truncated]", len(text)


def clip_reasoning(text: str | None) -> tuple[str | None, int]:
    """Keep the beginning and the end of long reasoning, where conclusions usually are."""
    if text is None:
        return None, 0
    if len(text) <= REASONING_HEAD + REASONING_TAIL:
        return text, len(text)
    omitted = len(text) - REASONING_HEAD - REASONING_TAIL
    return f"{text[:REASONING_HEAD]}\n\n… [{omitted:,} characters omitted] …\n\n{text[-REASONING_TAIL:]}", len(text)


def response_parts(raw_record: Mapping[str, Any]) -> dict[str, Any]:
    """Extract final content, reasoning and finish reason from a recorded response."""
    response = _mapping(raw_record.get("raw_output"))
    choices = response.get("choices")
    message: Mapping[str, Any] = {}
    finish = None
    if isinstance(choices, list) and choices and isinstance(choices[0], Mapping):
        message = _mapping(choices[0].get("message"))
        finish = choices[0].get("finish_reason")
    content = message.get("content")
    if not isinstance(content, str) or not content:
        for key in ("final_answer", "content", "output", "response", "raw_output"):
            candidate = response.get(key)
            if isinstance(candidate, str) and candidate:
                content = candidate
                break
    if not isinstance(content, str):
        content = None
    reasoning = message.get("reasoning_content") or response.get("thinking") or None
    metadata = _mapping(raw_record.get("metadata"))
    finish = metadata.get("finish_reason") or finish
    normalized = raw_record.get("normalized_output")
    return {
        "content": content,
        "reasoning": reasoning if isinstance(reasoning, str) and reasoning else None,
        "finish_reason": finish if isinstance(finish, str) else None,
        "normalized": normalized,
    }


def _jsonable(value: Any) -> Any:
    try:
        json.dumps(value)
        return value
    except (TypeError, ValueError):
        return str(value)


def case_record(raw_item: Mapping[str, Any], evaluation_item: Mapping[str, Any]) -> dict[str, Any]:
    raw = _mapping(raw_item.get("record"))
    evaluation = _mapping(evaluation_item.get("record"))
    parts = response_parts(raw)
    content, content_chars = clip(parts["content"], OUTPUT_LIMIT)
    reasoning, reasoning_chars = clip_reasoning(parts["reasoning"])
    metrics = [
        {"name": m.get("name"), "value": m.get("value"), "primary": bool(m.get("primary"))}
        for m in evaluation.get("metrics") or [] if isinstance(m, Mapping)
    ]
    return {
        "run_id": _text(raw.get("run_id")) or None,
        "attempt": int(raw_item.get("attempt") or 0),
        "timestamp_utc": raw_item.get("timestamp_utc"),
        "expected": _jsonable(evaluation.get("expected")),
        "prediction": _jsonable(evaluation.get("prediction")),
        "evaluation_valid": evaluation.get("valid"),
        "evaluation_error": evaluation.get("error"),
        "metrics": metrics,
        "output": content,
        "output_chars": content_chars,
        "reasoning": reasoning,
        "reasoning_chars": reasoning_chars,
        "normalized_output": _jsonable(parts["normalized"]),
        "finish_reason": parts["finish_reason"],
        "inference_valid": raw.get("valid"),
        "error_kind": raw.get("error_kind"),
        "error_message": raw.get("error_message"),
        "latency_ms": raw.get("latency_ms"),
        "input_tokens": raw.get("input_tokens"),
        "output_tokens": raw.get("output_tokens"),
    }


def cohort_cells(bundle: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Cells analysed by the Insights views: (scope, profile, model, capability, case keys)."""
    out = []
    scopes = _mapping(_mapping(bundle.get("overview")).get("comparison_scopes"))
    for scope_id, scope in scopes.items():
        scope = _mapping(scope)
        # Derived configurations (e.g. model-card reasoning budgets) keep their raw
        # records under the source model signature and a single source run.
        sources = {
            _text(m.get("model_signature")): (_text(m.get("source_model_signature")) or None, _text(m.get("source_run_id")) or None,
                                              _text(m.get("model_key")) or None)
            for m in _mapping(scope.get("decision")).get("model_summaries") or []
            if isinstance(m, Mapping)
        }
        for cell in _mapping(scope.get("diagnostics")).get("cells") or []:
            source_signature, source_run, model_key = sources.get(cell["model_signature"], (None, None, None))
            out.append({
                "scope": scope_id,
                "profile": _text(scope.get("profile")) or scope_id,
                "model_signature": cell["model_signature"],
                "source_model_signature": source_signature or cell["model_signature"],
                "source_run_id": source_run if source_signature else (cell.get("run_id") if scope_id in ("advanced-v2", "advanced-v2-extended") else None),
                "model_key": model_key,
                "capability_id": cell["capability_id"],
                "benchmark_signature": cell["benchmark_signature"],
                "case_keys": set(cell["cases"]),
            })
    return out


def _canonical_capability(raw_capability: str, dataset_id: str, known: set[str]) -> str:
    # Mirrors the projector: legacy math v2 records were tagged with the v1 capability id.
    if raw_capability == "mathematical-reasoning" and (
        dataset_id == "math-reasoning-controlled-v2" or "mathematical-reasoning-v2" in known
    ):
        return "mathematical-reasoning-v2"
    return raw_capability


def collect_cases(run_dirs: Iterable[Path], cells: list[dict[str, Any]]) -> dict[tuple[str, str], dict[str, dict[str, Any]]]:
    """Latest attempt per (model, capability, dataset:sample) restricted to cohort cells."""
    from .projector import _read_case_records

    wanted: dict[tuple[str, str], set[str]] = {}
    for cell in cells:
        wanted.setdefault((cell["model_signature"], cell["capability_id"]), set()).update(cell["case_keys"])
    known_caps = {cell["capability_id"] for cell in cells}
    # raw signature -> [(analysis signature, required run id or None)]
    targets: dict[str, set[tuple[str, str | None, str]]] = {}
    for cell in cells:
        source = cell.get("source_model_signature") or cell["model_signature"]
        targets.setdefault(source, set()).add((cell["model_signature"], cell.get("source_run_id"), cell["capability_id"]))
    # Runs owned by a derived configuration never leak into the plain source model.
    claimed = {run for entries in targets.values() for _, run, _ in entries if run}
    result: dict[tuple[str, str], dict[str, dict[str, Any]]] = {}
    for run_dir in run_dirs:
        manifest_path = run_dir / "run_manifest.json"
        try:
            run_id = json.loads(manifest_path.read_text())["run"]["run_id"]
        except (OSError, ValueError, KeyError, TypeError):
            continue
        for raw_item, evaluation_item in _read_case_records(run_dir, run_id):
            meta = _mapping(raw_item.get("metadata"))
            entries = targets.get(_text(meta.get("model_signature")))
            if not entries:
                continue
            record_run = _text(_mapping(raw_item.get("record")).get("run_id")) or run_id
            dataset_id = _text(meta.get("dataset_id"))
            capability = _canonical_capability(_text(meta.get("capability_id")), dataset_id, known_caps)
            key = f"{dataset_id}:{_text(meta.get('sample_id'))}"
            record = None
            for signature, required_run, required_cap in entries:
                if required_cap != capability:
                    continue
                if (required_run and required_run != record_run) or (not required_run and record_run in claimed):
                    continue
                if key not in wanted.get((signature, capability), ()):
                    continue
                record = record or case_record(raw_item, evaluation_item)
                bucket = result.setdefault((signature, capability), {})
                previous = bucket.get(key)
                order = (record["attempt"], _text(record["timestamp_utc"]))
                if previous is None or order >= (previous["attempt"], _text(previous["timestamp_utc"])):
                    bucket[key] = record
    return result


def sample_requests(root: Path, needed: Mapping[str, set[str]], cache_dir: Path, seed: int) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """Rebuild task requests for the needed (scope → capability ids) from pinned datasets.

    Returns ``inputs[f"{capability}|{dataset}:{sample}"]`` and a deduplicated prompt table.
    """
    from benchmark_core import resolve_capability_context
    from benchmark_core.tasks.contracts import TaskExecutionContext

    from ..runner.capability_data import load_capability_datasets
    from ..suite import load_capability_suite

    inputs: dict[str, dict[str, Any]] = {}
    prompts: dict[str, str] = {}
    for scope_id, capability_ids in needed.items():
        suite = load_capability_suite(root, suite_name=scope_id)
        profile_id = "core" if scope_id == "core" else suite.suite.default_profile
        profile = suite.profiles[profile_id]
        cache: dict = {}
        for capability in suite.resolved_capabilities:
            capability_id = capability.spec.capability_id
            if capability_id not in capability_ids:
                continue
            loaded = load_capability_datasets(suite=suite, capability=capability, profile=profile,
                                              profile_id=profile_id, cache_dir=cache_dir, seed=seed, cache=cache)
            context_metadata = resolve_capability_context(capability.spec, loaded)
            task = suite.tasks.get(capability.spec.task_id)
            for dataset_id, result in loaded.items():
                context = TaskExecutionContext(run_id="case-evidence", dataset_id=dataset_id,
                                               profile=profile_id, metadata=context_metadata)
                for sample in result.samples:
                    request = task.build_request(sample, context)
                    system = request.system_prompt or ""
                    prompt_id = hashlib.sha256(system.encode()).hexdigest()[:12]
                    prompts.setdefault(prompt_id, system)
                    labels = sample.metadata.get("labels") or context_metadata.get("labels")
                    inputs[f"{capability_id}|{dataset_id}:{sample.sample_id}"] = {
                        "input": _jsonable(request.input),
                        "prompt_id": prompt_id,
                        "reference": _jsonable(sample.expected),
                        "label_count": len(labels) if isinstance(labels, (list, tuple)) else None,
                        "task": capability.spec.task_id,
                    }
    return inputs, prompts


def file_name(signature: str) -> str:
    return hashlib.sha256(signature.encode()).hexdigest()[:20] + ".json"


def build_case_evidence(*, root: Path, bundle_path: Path, output_dir: Path, run_dirs: list[Path],
                        cache_dir: Path, seed: int = 42) -> dict[str, Any]:
    bundle = json.loads(bundle_path.read_text())
    cells = cohort_cells(bundle)
    cases = collect_cases(run_dirs, cells)
    needed: dict[str, set[str]] = {}
    for cell in cells:
        needed.setdefault(cell["scope"], set()).add(cell["capability_id"])
    inputs, prompts = sample_requests(root, needed, cache_dir, seed)

    models = {m["model_signature"]: m for m in _mapping(bundle.get("overview")).get("models") or [] if isinstance(m, Mapping)}
    output_dir.mkdir(parents=True, exist_ok=True)
    index: dict[str, Any] = {"schema_version": SCHEMA_VERSION,
                             "generated_at_utc": datetime.now(UTC).isoformat(),
                             "bundle_generated_at_utc": bundle.get("generated_at_utc"),
                             "prompts": prompts, "models": {}}
    coverage = {"cells": len(cells), "cases_expected": 0, "cases_found": 0, "inputs_missing": 0}
    by_model: dict[str, dict[str, Any]] = {}
    for cell in cells:
        signature, capability = cell["model_signature"], cell["capability_id"]
        found = cases.get((signature, capability), {})
        coverage["cases_expected"] += len(cell["case_keys"])
        coverage["cases_found"] += len(found)
        entries = {}
        for key, record in sorted(found.items()):
            request = inputs.get(f"{capability}|{key}")
            if request is None:
                coverage["inputs_missing"] += 1
            entries[key] = {**(request or {"input": None, "prompt_id": None, "reference": None}), **record}
        payload = by_model.setdefault(signature, {
            "schema_version": SCHEMA_VERSION, "model_signature": signature,
            "model_key": cell.get("model_key") or _text(_mapping(models.get(signature)).get("model_key")) or None,
            "source_model_signature": cell.get("source_model_signature"), "source_run_id": cell.get("source_run_id"),
            "capabilities": {}})
        payload["capabilities"][capability] = {
            "scope": cell["scope"], "benchmark_signature": cell["benchmark_signature"],
            "expected_cases": len(cell["case_keys"]), "cases": entries,
        }
    for signature, payload in by_model.items():
        name = file_name(signature)
        (output_dir / name).write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
        index["models"][signature] = {"file": name, "model_key": payload["model_key"],
                                      "capabilities": sorted(payload["capabilities"])}
    index["coverage"] = coverage
    (output_dir / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1))
    return {"output_dir": str(output_dir), "models": len(by_model), **coverage}
