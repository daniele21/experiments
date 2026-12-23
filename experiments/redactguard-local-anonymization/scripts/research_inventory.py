#!/usr/bin/env python3
"""Read-only inventory of RedactGuard runs. Export aggregate evidence, never text.

Includes extracted runs and ZIP archives without extracting them. Does not
invoke inference, load weights, make network requests, or modify any run.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[1]
MAX_JSON = 128 * 1024 * 1024
FIELDS = (
    "cases", "evaluated_cases", "inference_failures", "gold_count",
    "quality_gold_count", "predicted_count", "tp", "fp", "fn", "exact_tp",
    "system_tp", "system_fp", "system_fn", "gold_chars", "system_leaked_chars",
    "leaked_chars", "overredacted_chars", "non_pii_chars",
    "pii_recall", "system_pii_recall", "precision", "span_f1",
    "exact_match_recall", "system_leakage_rate", "leakage_rate",
    "over_redaction_rate", "zero_leak_document_rate",
    "system_zero_leak_document_rate", "inference_success_rate",
    "evaluated_case_coverage", "unresolved_item_count",
    "latency_p50_ms", "latency_p95_ms", "latency_p99_ms",
)
PROFILES = ("general", "healthcare", "financial", "legal")
IDENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}(?:/[A-Za-z0-9][A-Za-z0-9_.-]{0,95})?")
HEX = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
RUN = re.compile(r"\d{8}T\d{6}Z-[A-Za-z0-9-]{1,100}")
DATE = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True,
                                     separators=(",", ":"), default=str).encode()).hexdigest()


def safe_id(value):
    if isinstance(value, str) and IDENT.fullmatch(value):
        return value
    return "unknown-" + digest(value)[:12]


def safe_hash(value):
    return value if isinstance(value, str) and HEX.fullmatch(value) else None


def number(value):
    return value if type(value) in (int, float) and math.isfinite(value) else None


def scalar_metrics(value):
    if not isinstance(value, dict):
        return {}
    return {key: value[key] for key in FIELDS
            if key in value and number(value[key]) is not None}


def dataset_family(value):
    s = str(value or "").lower().replace("\\", "/")
    if "hc-synthetic" in s:
        return "healthcare"
    if "amb-synthetic" in s:
        return "ambiguous"
    for prefix in ("spaccc", "asq", "e3c", "realistic", "healthcare",
                   "ambiguous", "challenge", "smoke", "document-e2e", "documents"):
        if re.search(r"(?:^|[/_-])" + re.escape(prefix) + r"(?:$|[/_.-])", s):
            return "document-e2e" if prefix == "documents" else prefix
    return "unknown"


def dataset_identity(manifest, suite):
    value = suite.get("dataset_id") or manifest.get("dataset_id")
    fallback = manifest.get("dataset")
    family = dataset_family(value) if value else dataset_family(fallback)
    if family == "unknown":
        family = dataset_family(fallback)
    # Retain versioned dataset identifiers, never absolute/local dataset paths.
    if value and family != "unknown" and isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", value):
        return family, value
    return family, None


def fingerprint(rows, model, expected):
    if not isinstance(rows, list) or type(expected) is not int or expected <= 0:
        return None
    own = [r for r in rows if isinstance(r, dict) and r.get("model") == model]
    if len(own) != expected:
        return None
    values = []
    for r in own:
        ident, content = r.get("case_id"), r.get("semantic_content_sha256")
        if not isinstance(ident, str) or not re.fullmatch(r"[0-9a-f]{64}", str(content or "")):
            return None
        if type(r.get("gold_count")) is not int or r["gold_count"] < 0:
            return None
        values.append([ident, content, r["gold_count"], r.get("gold_version"), r.get("profile")])
    if len({v[0] for v in values}) != expected:
        return None
    # A content+gold-count fingerprint is NOT proof that annotation offsets
    # or inference protocols are identical. It is a candidate cohort key.
    return digest(sorted(values, key=lambda x: x[0]))


def collect_run(manifest, metrics, rows, suite, location_kind):
    manifest = manifest if isinstance(manifest, dict) else {}
    metrics = metrics if isinstance(metrics, dict) else {}
    suite = suite if isinstance(suite, dict) else {}
    if not (manifest.get("run_id") or suite.get("suite_id") or any(
            isinstance(v, dict) and ("cases" in v or "micro" in v)
            for v in metrics.values())):
        return None
    family, version = dataset_identity(manifest, suite)
    if version is None and isinstance(rows, list):
        versions = {r.get("gold_version") for r in rows if isinstance(r, dict)
                    and isinstance(r.get("gold_version"), str)}
        if len(versions) == 1:
            candidate = next(iter(versions))
            if dataset_family(candidate) == family != "unknown" and re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", candidate):
                version = candidate
    run_id = manifest.get("run_id") or suite.get("suite_id")
    run_id = run_id if isinstance(run_id, str) and RUN.fullmatch(run_id) else "unknown-" + digest(run_id)[:12]
    date = manifest.get("created_at") or suite.get("completed_at") or suite.get("started_at")
    date = date if isinstance(date, str) and DATE.fullmatch(date) else None
    schema = manifest.get("evaluation_schema")
    schema = schema if isinstance(schema, str) and re.fullmatch(r"redactguard-evaluation-v\d+", schema) else None
    contract = manifest.get("redactguard_contract") or {}
    if not isinstance(contract, dict):
        contract = {}
    contract_hash = safe_hash(contract.get("snapshot_sha256"))
    backend = manifest.get("backend") or suite.get("backend")
    provider = "cloud" if backend == "openai_api" else "local" if backend == "korgis" or manifest.get("korgis") else "unknown"
    kind = manifest.get("kind") or location_kind or "quality"
    kind = kind if kind in ("quality", "latency", "documents") else "other"
    declared = manifest.get("models") or suite.get("models") or []
    declared = declared if isinstance(declared, list) else []
    models = sorted(set(x for x in declared if isinstance(x, str)) |
                    set(x for x in metrics if isinstance(x, str)))
    cases = number(manifest.get("cases"))
    benchmark_commit = safe_hash(manifest.get("benchmark_commit"))
    status = suite.get("status")
    scope = suite.get("benchmark_scope")
    scope = scope if scope in ("smoke", "full", "quality", "benchmark") else None
    result = {
        "run_id": run_id, "created_at": date, "dataset_family": family,
        "dataset_version": version, "kind": kind, "provider": provider,
        "planned_cases": cases, "evaluation_schema": schema,
        "contract_sha256": contract_hash, "benchmark_commit": benchmark_commit,
        "suite_status": status if status in ("completed", "failed", "running", "preparing", "aborted") else None,
        "scope": scope, "cache_disabled": suite.get("inference_cache_max_entries") == 0
            if "inference_cache_max_entries" in suite else None,
        "has_manifest": bool(manifest), "has_metrics": bool(metrics),
        "models": [],
    }
    for model in models:
        m = metrics.get(model)
        m = m if isinstance(m, dict) else {}
        micro = m.get("micro") if isinstance(m.get("micro"), dict) else m
        values = scalar_metrics(micro)
        planned = cases if type(cases) is int else values.get("cases")
        fp = fingerprint(rows, model, values.get("cases")) if kind == "quality" else None
        quality = micro.get("quality_available")
        state = micro.get("status")
        state = state if state in ("ok", "contract_failed", "no_valid_inference") else None
        cohort = digest([family, version, schema, contract_hash, fp])[:20] if (
            family != "unknown" and version and schema and contract_hash and fp
        ) else None
        full = (bool(manifest) and bool(m) and type(planned) is int and planned > 0
                and values.get("cases") == planned
                and type(values.get("evaluated_cases")) is int
                and type(values.get("inference_failures")) is int
                and values["evaluated_cases"] >= 0 and values["inference_failures"] >= 0
                and values["evaluated_cases"] + values["inference_failures"] == planned)
        profiles = m.get("by_profile") or {}
        profiles = profiles if isinstance(profiles, dict) else {}
        settings = (manifest.get("inference_settings") or {})
        settings = settings.get(model) if isinstance(settings, dict) else None
        result["models"].append({
            "model": safe_id(model), "status": state,
            "quality_available": quality if type(quality) is bool else None,
            "full_accounting": full,
            "has_metrics": bool(m),
            "input_fingerprint": fp, "candidate_cohort": cohort,
            "inference_settings_sha256": digest(settings) if isinstance(settings, dict) else None,
            "metrics": values,
            "by_profile": {p: scalar_metrics(profiles[p]) for p in PROFILES if p in profiles},
        })
    # Deduplicate exact copies across extracted directories and archives;
    # changed/remediated versions of the same run remain separate.
    result["evidence_id"] = digest(result)[:24]
    return result


def inventory(root):
    root = root.resolve()
    runs = {}
    errors = Counter()
    archive_count = 0

    def add(manifest, metrics, rows, suite, location_kind, source):
        record = collect_run(manifest, metrics, rows, suite, location_kind)
        if record:
            key = record["evidence_id"]
            if key in runs:
                runs[key]["copies"][source] += 1
            else:
                record["copies"] = Counter({source: 1})
                runs[key] = record

    def read_file(p):
        try:
            if p.is_symlink() or not p.is_file():
                return None
            if p.stat().st_size > MAX_JSON:
                errors["oversize_json"] += 1
                return None
            return json.loads(p.read_bytes())
        except (OSError, ValueError):
            errors["unreadable_json"] += 1
            return None

    for directory, dirs, names in os.walk(root, followlinks=False):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and not (Path(directory) / d).is_symlink())
        p = Path(directory)
        if p.name == "published":
            dirs[:] = []
            continue
        if "manifest.json" in names or "metrics.json" in names:
            kind = p.name if p.name in ("quality", "latency", "documents") else None
            parent = p.parent if kind else p
            add(read_file(p / "manifest.json"), read_file(p / "metrics.json"),
                read_file(p / "rows.json"), read_file(parent / "suite.json"), kind, "directory")
        elif "suite.json" in names and not any((p / k / "manifest.json").is_file() or
                 (p / k / "metrics.json").is_file() for k in ("quality", "latency")):
            add(None, None, None, read_file(p / "suite.json"), "quality", "directory")
        for name in sorted(names):
            if not name.lower().endswith(".zip") or (p / name).is_symlink():
                continue
            archive_count += 1
            try:
                with ZipFile(p / name) as z:
                    members = {}
                    for info in z.infolist():
                        path = PurePosixPath(info.filename)
                        if info.is_dir() or path.is_absolute() or ".." in path.parts or "\\" in info.filename:
                            continue
                        if path.name in ("manifest.json", "metrics.json", "rows.json", "suite.json"):
                            if str(path) in members:
                                raise ValueError("ambiguous archive member")
                            members[str(path)] = info

                    def read_member(path):
                        info = members.get(str(path))
                        if not info:
                            return None
                        if info.file_size > MAX_JSON:
                            errors["oversize_json"] += 1
                            return None
                        try:
                            return json.loads(z.read(info))
                        except (OSError, ValueError, BadZipFile, RuntimeError):
                            errors["unreadable_json"] += 1
                            return None

                    parents = {PurePosixPath(s).parent for s in members
                               if PurePosixPath(s).name in ("manifest.json", "metrics.json")}
                    for parent in sorted(parents, key=str):
                        kind = parent.name if parent.name in ("quality", "latency", "documents") else None
                        suite_parent = parent.parent if kind else parent
                        add(read_member(parent / "manifest.json"), read_member(parent / "metrics.json"),
                            read_member(parent / "rows.json"), read_member(suite_parent / "suite.json"), kind, "zip")
                    for s in sorted(members):
                        parent = PurePosixPath(s).parent
                        if PurePosixPath(s).name == "suite.json" and parent not in parents and not any(
                                parent / k in parents for k in ("quality", "latency")):
                            add(None, None, None, read_member(s), "quality", "zip")
            except (OSError, ValueError, BadZipFile, RuntimeError):
                errors["unreadable_archive"] += 1

    records = sorted(runs.values(), key=lambda r: (r["created_at"] or "", r["run_id"], r["evidence_id"]), reverse=True)
    by_dataset = defaultdict(lambda: {"runs": 0, "quality_runs": 0, "model_ids": set(), "evaluations": 0, "complete_quality_model_records": 0})
    candidates = defaultdict(list)
    for r in records:
        g = by_dataset[r["dataset_family"]]
        g["runs"] += 1
        g["quality_runs"] += r["kind"] == "quality"
        for m in r["models"]:
            g["model_ids"].add(m["model"])
            if r["kind"] == "quality" and m["has_metrics"]:
                g["evaluations"] += 1
                g["complete_quality_model_records"] += m["full_accounting"]
            if m["candidate_cohort"]:
                candidates[m["candidate_cohort"]].append({
                    "evidence_id": r["evidence_id"], "model": m["model"],
                    "provider": r["provider"], "full_accounting": m["full_accounting"],
                })
    return {
        "schema": "redactguard-research-inventory-v1",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "scope": "metadata and allowlisted scalar aggregates only; no source text or predictions",
        "limitations": [
            "Candidate cohorts match dataset version, evaluation schema, contract snapshot and input content/gold-count fingerprint; not proof of identical annotations or runtime protocol.",
            "Run completeness and full_accounting are inventory checks, not publication approval.",
            "Repeated evaluations are not independent cases. No aggregate ranking is computed across datasets.",
            "Partial runs without stored metrics are inventoried without deriving quality from raw output. Nested archives are not expanded.",
        ],
        "counts": {"unique_run_records": len(records), "archives_scanned": archive_count,
                   "quality_model_evaluations": sum(m["has_metrics"] for r in records if r["kind"] == "quality" for m in r["models"]),
                   "fully_accounted_quality_records": sum(m["full_accounting"] for r in records if r["kind"] == "quality" for m in r["models"]),
                   "issues": dict(errors)},
        "datasets": {k: {**v, "model_ids": sorted(v["model_ids"])} for k, v in sorted(by_dataset.items())},
        "candidate_cohorts": [{"id": k, "members": v} for k, v in sorted(candidates.items())],
        "runs": records,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, default=ROOT / "results")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not args.results.is_dir():
        parser.error("Results directory does not exist")
    report = inventory(args.results)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(report, file, ensure_ascii=False, indent=2, allow_nan=False)
        file.write("\n")
    print(json.dumps(report["counts"], indent=2))
    for dataset, group in report["datasets"].items():
        print(dataset, ":", group["quality_runs"], "quality runs /", len(group["model_ids"]), "models")
    print("Share only the inventory JSON, not the underlying results.")


if __name__ == "__main__":
    main()
