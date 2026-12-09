from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from zipfile import ZipFile

SPEC = importlib.util.spec_from_file_location(
    "research_inventory", Path(__file__).resolve().parents[1] / "scripts/research_inventory.py"
)
assert SPEC and SPEC.loader
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)

MODEL = "qwen3.5-9b-q4km"


def fixture():
    manifest = {
        "run_id": "20261103T120000Z-suite-1234abcd-quality",
        "created_at": "2026-11-03T12:00:00+00:00",
        "dataset": "/Users/PRIVATE/data/e3c/cases.jsonl",
        "kind": "quality", "cases": 1, "models": [MODEL],
        "evaluation_schema": "redactguard-evaluation-v3",
        "redactguard_contract": {"snapshot_sha256": "a" * 64},
        "backend": "korgis",
    }
    metrics = {MODEL: {
        "status": "ok", "quality_available": True, "cases": 1,
        "evaluated_cases": 1, "inference_failures": 0, "system_pii_recall": 1,
        "precision": 0.75, "system_leakage_rate": 0,
        "by_document": {"PRIVATE_DOCUMENT": {"text": "PRIVATE_TEXT"}},
        "by_profile": {"healthcare": {"cases": 1, "precision": 0.75, "text": "PRIVATE_TEXT"}},
    }}
    rows = [{"model": MODEL, "case_id": "PRIVATE_CASE_ID", "semantic_content_sha256": "b" * 64,
             "gold_count": 1, "gold_version": "e3c_it_v1", "profile": "healthcare",
             "false_negatives": [{"value": "PRIVATE_PII"}]}]
    suite = {"suite_id": "20261103T120000Z-suite-1234abcd",
             "dataset_id": "e3c_it_v1", "status": "completed", "models": [MODEL]}
    return manifest, metrics, rows, suite


def test_census_deduplicates_archived_run_and_never_exports_private_text(tmp_path):
    manifest, metrics, rows, suite = fixture()
    root = tmp_path / "suites" / suite["suite_id"]
    quality = root / "quality"
    quality.mkdir(parents=True)
    records = {"manifest.json": manifest, "metrics.json": metrics, "rows.json": rows}
    for name, value in records.items():
        (quality / name).write_text(json.dumps(value))
    (root / "suite.json").write_text(json.dumps(suite))
    with ZipFile(tmp_path / "suites.zip", "w") as archive:
        for name, value in records.items():
            archive.writestr(f"suites/{suite['suite_id']}/quality/{name}", json.dumps(value))
        archive.writestr(f"suites/{suite['suite_id']}/suite.json", json.dumps(suite))
    report = module.inventory(tmp_path)
    assert report["counts"]["unique_run_records"] == 1
    assert report["counts"]["quality_model_evaluations"] == 1
    assert report["runs"][0]["copies"] == {"directory": 1, "zip": 1}
    model = report["runs"][0]["models"][0]
    assert model["full_accounting"]
    assert model["candidate_cohort"]
    assert model["by_profile"]["healthcare"]["precision"] == 0.75
    serialized = json.dumps(report)
    for private in ("PRIVATE_TEXT", "PRIVATE_DOCUMENT", "PRIVATE_PII", "PRIVATE_CASE_ID", "/Users/PRIVATE"):
        assert private not in serialized


def test_census_preserves_changed_run_and_cloud_cohort_provenance():
    manifest, metrics, rows, suite = fixture()
    first = module.collect_run(manifest, metrics, rows, suite, "quality")
    manifest = {**manifest, "backend": "openai_api"}
    second = module.collect_run(manifest, metrics, rows, suite, "quality")
    assert first["evidence_id"] != second["evidence_id"]
    assert second["provider"] == "cloud"
    assert first["models"][0]["candidate_cohort"] == second["models"][0]["candidate_cohort"]
    assert module.collect_run(manifest, metrics, [], suite, "quality")["models"][0]["candidate_cohort"] is None
    changed = module.collect_run(manifest, metrics, [{**rows[0], "gold_count": 2}], suite, "quality")
    assert changed["models"][0]["candidate_cohort"] != second["models"][0]["candidate_cohort"]


def test_failed_suite_does_not_count_planned_models_as_evaluations(tmp_path):
    _, _, _, suite = fixture()
    suite["status"] = "failed"
    (tmp_path / "suite.json").write_text(json.dumps(suite))
    report = module.inventory(tmp_path)
    assert report["counts"]["unique_run_records"] == 1
    assert report["counts"]["quality_model_evaluations"] == 0
    assert not report["runs"][0]["models"][0]["full_accounting"]


def test_dataset_versions_are_kept_separate():
    for value, expected in (
        ("spaccc_es_clinical_gold_v1", "spaccc"),
        ("asq_phi_v2", "asq"),
        ("e3c_it_v1", "e3c"),
        ("healthcare_synthetic_v1", "healthcare"),
        ("ambiguous_synthetic_v1", "ambiguous"),
        ("challenge_v0.1", "challenge"),
        ("realistic-v1", "realistic"),
    ):
        assert module.dataset_family(value) == expected
