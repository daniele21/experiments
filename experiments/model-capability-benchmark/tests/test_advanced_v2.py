"""Offline v2 contract and lineage tests; never call a real model or paid judge."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from benchmark_core import InferenceResult, TaskExecutionContext

from model_capability_bench.analytics.comparison_scope import ADVANCED_V2_SIGNATURES
from model_capability_bench.coding import evaluate, sandbox
from model_capability_bench.observability import benchmark_signature
from model_capability_bench.runner.capability_data import load_capability_datasets
from model_capability_bench.runner.planning import plan_benchmark
from model_capability_bench.suite import load_capability_suite

ROOT = Path(__file__).resolve().parents[1]
CODING = json.loads((ROOT / "data/advanced-v2-coding.json").read_text())["cases"]
CODING_EXT = json.loads((ROOT / "data/advanced-v2x-coding.json").read_text())["cases"]


def load(suite, cap, profile, tmp_path):
    return load_capability_datasets(
        suite=suite,
        capability=cap,
        profile=suite.profiles[profile],
        profile_id=profile,
        cache_dir=tmp_path,
        seed=42,
        cache={},
    )


def oracle(task_id, expected):
    if task_id == "grounded-qa":
        return {
            "answer": expected["answer"],
            "abstain": not expected["answerable"],
            "evidence_ids": expected["evidence_ids"],
        }
    if task_id == "calibrated-intent-classification":
        return {"label": expected, "confidence": 1.0}
    if task_id == "intent-classification":
        return {"label": expected}
    if task_id == "mathematical-reasoning":
        return {"answer": expected}
    if task_id == "coding":
        return {"code": expected["reference"]}
    return expected


def inference(output):
    return InferenceResult(
        provider_id="test",
        model_id="oracle",
        raw_output=output,
        normalized_output=output,
        latency_ms=1,
    )


def test_v2_contracts_and_lineage(tmp_path):
    suite = load_capability_suite(ROOT, suite_name="advanced-v2")
    assert suite.suite.version == "2"
    assert plan_benchmark(suite, profile_id="advanced-v2")["planned_cases_per_model"] == 96
    assert plan_benchmark(suite, profile_id="quick")["planned_cases_per_model"] == 48
    for cap in suite.resolved_capabilities:
        task = suite.tasks.get(cap.spec.task_id)
        full = load(suite, cap, "advanced-v2", tmp_path)
        quick = load(suite, cap, "quick", tmp_path)
        signatures = []
        for profile, datasets in [("advanced-v2", full), ("quick", quick)]:
            signatures.append(
                benchmark_signature(
                    suite_id=suite.suite.suite_id,
                    suite_version=suite.suite.version,
                    capability=cap,
                    task=task,
                    loaded_datasets=datasets,
                    profile_id=profile,
                    generation=suite.suite.generation,
                    seed=42,
                )
            )
        assert signatures[0] == ADVANCED_V2_SIGNATURES[cap.spec.capability_id]
        assert signatures[0] != signatures[1]
        for did, result in full.items():
            samples = result.samples
            assert len(samples) == 16 and len({s.sample_id for s in samples}) == 16
            assert list(quick[did].samples) == list(samples[:8])
            assert all(s.metadata["quick"] == (i < 8) for i, s in enumerate(samples))
            if cap.spec.task_id == "calibrated-intent-classification":
                assert sum(s.expected == "other" for s in samples) == 8
                assert len({s.metadata["pair_id"] for s in samples[:8]}) == 4
            if cap.spec.task_id == "intent-classification":
                assert len({s.expected for s in samples[:8]}) == 8
            for sample in samples:
                ctx = TaskExecutionContext(
                    run_id="oracle",
                    dataset_id=did,
                    profile="advanced-v2",
                    generation=suite.suite.generation,
                )
                request = task.build_request(sample, ctx)
                if cap.spec.task_id == "coding":
                    assert "reference" not in request.input and "tests" not in request.input
                    continue
                output = oracle(cap.spec.task_id, sample.expected)
                result = task.evaluate(sample, inference(output), ctx)
                primary = next(m.name for m in cap.spec.metrics if m.primary)
                assert result.valid, sample.sample_id
                assert next(m.value for m in result.metrics if m.name == primary) == 1, (
                    sample.sample_id
                )
                if cap.spec.task_id == "grounded-qa":
                    for evidence in sample.expected["acceptable_evidence_sets"]:
                        result = task.evaluate(
                            sample, inference({**output, "evidence_ids": evidence}), ctx
                        )
                        assert next(m.value for m in result.metrics if m.name == primary) == 1
                    result = task.evaluate(
                        sample, inference({**output, "evidence_ids": ["unknown"]}), ctx
                    )
                    # Abstention is judged on the abstain flag alone; answers need real evidence.
                    expected_value = 0 if sample.expected["answerable"] else 1
                    assert next(m.value for m in result.metrics if m.name == primary) == expected_value
                if cap.spec.task_id == "calibrated-intent-classification":
                    result = task.evaluate(
                        sample, inference({"label": "invented", "confidence": 1}), ctx
                    )
                    assert not result.valid
                    assert next(m.value for m in result.metrics if m.name == primary) == 0


def trusted_worker(payload, **kwargs):
    # Only checked-in, authored reference solutions; never execute model output on host.
    assert payload["code"] in {c["expected"]["reference"] for c in CODING + CODING_EXT}
    return json.loads(
        subprocess.check_output(
            [sys.executable, "-I", "-B", str(sandbox.WORKER)],
            input=json.dumps(payload).encode(),
            timeout=20,
        )
    )


def test_all_reference_solutions_and_scoring(monkeypatch):
    monkeypatch.setattr(evaluate, "execute", trusted_worker)
    assert sum(len(c["expected"]["tests"]) for c in CODING) == 212
    assert all(12 <= len(c["expected"]["tests"]) <= 14 for c in CODING_EXT)
    for case in CODING + CODING_EXT:
        e = case["expected"]
        result = evaluate.evaluate_functional(e["reference"], e, image="unused", timeout=45)
        assert result["pass_at_1"] == 1, (case["sample_id"], result)
        assert result["passed_tests"] == result["total_tests"] == len(e["tests"])


def test_coding_partial_mutation_timeout_and_infrastructure(monkeypatch):
    e = {
        "mode": "function",
        "entry_point": "solve",
        "preserve_args": True,
        "tests": [{"args": [[1]], "expected": 1}, {"args": [[2]], "expected": 2}],
    }

    def fake(payload, **kwargs):
        assert "tests" not in payload and "reference" not in payload
        return {
            "status": "ok",
            "results": [{"value": 1, "mutated": False}, {"value": 2, "mutated": True}],
        }

    monkeypatch.setattr(evaluate, "execute", fake)
    result = evaluate.evaluate_functional(
        "def solve(xs): return xs[0]", e, image="unused", timeout=45
    )
    assert result["pass_at_1"] == 0 and result["test_pass_rate"] == 0.5
    assert not evaluate.equal(True, 1)
    monkeypatch.setattr(evaluate, "execute", lambda *a, **k: {"status": "timeout"})
    assert evaluate.evaluate_functional("x", e, image="unused", timeout=45)["timeout"] == 1

    def unavailable(*a, **k):
        raise sandbox.SandboxUnavailable("offline")

    monkeypatch.setattr(evaluate, "execute", unavailable)
    with pytest.raises(sandbox.SandboxUnavailable):
        evaluate.evaluate_functional("x", e, image="unused", timeout=45)


@pytest.mark.skipif(
    os.environ.get("MCB_RUN_DOCKER_TESTS") != "1", reason="requires pinned Docker image"
)
def test_docker_reference_solutions():
    suite = load_capability_suite(ROOT, suite_name="advanced-v2")
    image = suite.tasks.get("coding").spec.options["sandbox_image"]
    sandbox.preflight(image)
    for case in CODING + CODING_EXT:
        e = case["expected"]
        assert (
            evaluate.evaluate_functional(e["reference"], e, image=image, timeout=45)["pass_at_1"]
            == 1
        )


def test_full_and_quick_projection(tmp_path, monkeypatch):
    from model_capability_bench.analytics.dashboard_export import export_dashboard_data
    from model_capability_bench.analytics.projector import project_results
    from model_capability_bench.runner import CapabilityRunner, EvidenceStore, RunnerConfig
    from model_capability_bench.runner.manifest import write_run_artifacts

    suite = load_capability_suite(ROOT, suite_name="advanced-v2")
    extended_suite = load_capability_suite(ROOT, suite_name="advanced-v2-extended")
    outputs = {}
    for cap in extended_suite.resolved_capabilities:
        for data in load(extended_suite, cap, "advanced-v2-extended", tmp_path).values():
            outputs.update(
                {s.sample_id: oracle(cap.spec.task_id, s.expected) for s in data.samples}
            )

    class Oracle:
        provider_id = "fixture"

        def generate(self, request):
            return inference(outputs[request.request_id.rsplit(":", 1)[1]])

    class Runtime:
        def configure_reasoning(self, controls):
            pass

        def prepare(self, model):
            return Oracle()

        def release(self, model):
            pass

    monkeypatch.setattr(sandbox, "preflight", lambda image: {"image": image})
    monkeypatch.setattr(evaluate, "execute", trusted_worker)

    def run(profile, bundle=suite):
        run_dir = tmp_path / "runs" / f"fixture-{profile}"
        config = RunnerConfig(
            run_group="fixture",
            profile=profile,
            run_id=run_dir.name,
            model_keys=("qwen3.5-2b-q4km",),
            seed=42,
        )
        runner = CapabilityRunner(
            suite=bundle,
            runtime_resolver=lambda model: Runtime(),
            evidence_store=EvidenceStore(run_dir),
            cache_dir=tmp_path,
            environ={"KORGIS_BASE_URL": "http://fake.local/v1"},
        )
        summary = runner.run(config)
        assert (
            summary.planned_cases
            == summary.completed_cases
            == {"advanced-v2": 96, "advanced-v2-extended": 192}.get(profile, 48)
        )
        write_run_artifacts(suite=bundle, config=config, summary=summary, output_dir=run_dir)
        manifest = json.loads((run_dir / "run_manifest.json").read_text())
        assert "suite-advanced-v2.yaml" in manifest["config_checksums"]
        projection = project_results(results_root=tmp_path)
        exported = export_dashboard_data(
            database_path=Path(projection.database_path), output_dir=tmp_path / "dashboard"
        )
        return json.loads(Path(exported["bundle"]).read_text())

    full = run("advanced-v2")
    scopes = full["overview"]["comparison_scopes"]
    assert scopes["advanced-v2"]["coverage"][0]["eligible"]
    assert scopes["advanced-v2"]["decision"]["model_summaries"][0]["overall_quality_score"] == 100
    assert len(scopes["advanced-v2"]["binary_evidence"]) == 6
    assert scopes["advanced-v2"]["diagnostics"]["models"][0]["n"] == 96
    skills = scopes["advanced-v2"]["skills"]
    assert skills["profiles"][0]["n"] == 96 and skills["profiles"][0]["overall"] == 1
    assert all(row["signal"] == "inconclusive" for row in skills["profiles"][0]["skills"])
    assert not any(c["eligible"] for c in scopes["advanced-v2-extended"]["coverage"])  # 96 cases are not Extended
    # Extended nests the 96 cases with its own cohort and signatures; the 96-case scope is untouched.
    extended = run("advanced-v2-extended", extended_suite)["overview"]["comparison_scopes"]
    assert extended["advanced-v2"] == scopes["advanced-v2"]
    xl = extended["advanced-v2-extended"]
    assert xl["coverage"][0]["eligible"] and xl["diagnostics"]["models"][0]["n"] == 192
    assert xl["decision"]["model_summaries"][0]["overall_quality_score"] == 100
    assert xl["skills"]["profiles"][0]["n"] == 192 and xl["skills"]["profiles"][0]["oos"]["pairs_n"] == 16
    scopes = extended
    # Deliberately run Quick last with wrong outputs: must not supersede any full cell or evidence.
    for sample_id, value in list(outputs.items()):
        if sample_id.startswith("adv2-math-"):
            outputs[sample_id] = {"answer": "wrong"}
    after = run("quick")
    assert after["overview"]["comparison_scopes"] == scopes
    assert len(after["runs"]) == 3


def test_v2_math_compares_numeric_answers_by_exact_value():
    from model_capability_bench.tasks.advanced_v2 import MathematicalReasoningV2Task as T
    from model_capability_bench.tasks.advanced_v2 import numeric_value

    same = T._normalized
    assert same("3") == same("3/1") == same("6/2") == same("3.0") == same(" 3 ")
    assert same("9/17") == same("18/34") and same("9/17") != same("0.53")
    assert same("6,000") == same("6000") and same("1,5") != same("1.5")
    assert same("-1/2") == same("-0.5") and numeric_value("1/0") is None
    assert same("Yes") == same("yes") and same("x/2") != same("1/2")


def _v2_case(task_id, sample_id, tmp_path):
    suite = load_capability_suite(ROOT, suite_name="advanced-v2")
    cap = next(c for c in suite.resolved_capabilities if c.spec.task_id == task_id)
    task = suite.tasks.get(task_id)
    for did, result in load(suite, cap, "advanced-v2", tmp_path).items():
        for sample in result.samples:
            if sample.sample_id == sample_id:
                ctx = TaskExecutionContext(run_id="t", dataset_id=did, profile="advanced-v2",
                                           generation=suite.suite.generation)
                return task, sample, ctx
    raise AssertionError(sample_id)


def _metrics(task, sample, ctx, output):
    return {m.name: m.value for m in task.evaluate(sample, inference(output), ctx).metrics}


def test_v2_qa_scores_abstention_by_flag_and_tolerates_one_redundant_citation(tmp_path):
    task, sample, ctx = _v2_case("grounded-qa", "adv2-qa-03", tmp_path)  # unanswerable
    m = _metrics(task, sample, ctx, {"answer": "undetermined", "abstain": True, "evidence_ids": ["A", "B"]})
    assert m["grounded_correct"] == 1 and m["qa_correct"] == 1 and m["evidence_exact_match"] == 0
    assert _metrics(task, sample, ctx, {"answer": "40", "abstain": False, "evidence_ids": ["A"]})["grounded_correct"] == 0

    task, sample, ctx = _v2_case("grounded-qa", "adv2-qa-07", tmp_path)  # answer 12, evidence [A] of A-C
    answer = {"answer": "12", "abstain": False}
    one_extra = _metrics(task, sample, ctx, {**answer, "evidence_ids": ["A", "B"]})
    assert one_extra["grounded_correct"] == 1 and one_extra["evidence_exact_match"] == 0
    assert one_extra["evidence_precision"] == 0.5 and one_extra["evidence_recall"] == 1
    assert _metrics(task, sample, ctx, {**answer, "evidence_ids": ["A", "B", "C"]})["grounded_correct"] == 0
    assert _metrics(task, sample, ctx, {**answer, "evidence_ids": ["A", "Z"]})["grounded_correct"] == 0
    assert _metrics(task, sample, ctx, {**answer, "evidence_ids": ["B"]})["evidence_recall"] == 0
    wrong = _metrics(task, sample, ctx, {"answer": "10", "abstain": False, "evidence_ids": ["A"]})
    assert wrong["grounded_correct"] == 0 and wrong["evidence_exact_match"] == 1


def test_v2_oos_splits_detection_from_in_scope_routing(tmp_path):
    task, other, ctx = _v2_case("calibrated-intent-classification", "adv2-oos-02", tmp_path)
    missed = task.evaluate(other, inference({"label": "payment_pending", "confidence": 0.9}), ctx)
    assert next(m for m in missed.metrics if m.name == "oos_correct").primary
    m = {x.name: x.value for x in missed.metrics}
    assert m["oos_correct"] == 0 and m["oos_detected"] == 0 and m["false_oos"] is None
    assert m["in_scope_label_correct"] is None

    task, inside, ctx = _v2_case("calibrated-intent-classification", "adv2-oos-01", tmp_path)
    m = _metrics(task, inside, ctx, {"label": "other", "confidence": 0.6})
    assert m["oos_correct"] == 0 and m["false_oos"] == 1 and m["oos_detected"] is None
    m = _metrics(task, inside, ctx, {"label": "payment_duplicate", "confidence": 0.6})
    assert m["oos_correct"] == 1 and m["false_oos"] == 0 and m["in_scope_label_correct"] == 0
    m = _metrics(task, inside, ctx, {"label": "payment_pending", "confidence": 7})  # invalid confidence
    assert m["oos_correct"] == 0 and m["in_scope_label_correct"] == 0


def test_v2_math_schema_puts_work_before_the_scored_answer(tmp_path):
    task, sample, ctx = _v2_case("mathematical-reasoning", "adv2-math-02", tmp_path)
    schema = task.build_request(sample, ctx).response_schema
    assert list(schema["properties"]) == ["work", "answer"] and schema["required"] == ["work", "answer"]
    assert _metrics(task, sample, ctx, {"work": "P = 18/34", "answer": "18/34"})["final_answer_accuracy"] == 1
    assert _metrics(task, sample, ctx, {"work": "9/17", "answer": "0.53"})["final_answer_accuracy"] == 0


def test_extended_suite_contracts(tmp_path):
    from model_capability_bench.analytics.comparison_scope import (
        ADVANCED_V2X_SIGNATURES,
        v2_expected_ids,
    )

    suite = load_capability_suite(ROOT, suite_name="advanced-v2-extended")
    assert plan_benchmark(suite, profile_id="advanced-v2-extended")["planned_cases_per_model"] == 192
    for cap in suite.resolved_capabilities:
        task = suite.tasks.get(cap.spec.task_id)
        data = load(suite, cap, "advanced-v2-extended", tmp_path)
        assert {(d, s.sample_id) for d, r in data.items() for s in r.samples} == v2_expected_ids(cap.spec.capability_id, 32)
        assert benchmark_signature(
            suite_id=suite.suite.suite_id, suite_version=suite.suite.version, capability=cap, task=task,
            loaded_datasets=data, profile_id="advanced-v2-extended", generation=suite.suite.generation, seed=42,
        ) == ADVANCED_V2X_SIGNATURES[cap.spec.capability_id]
        for did, result in data.items():
            for sample in result.samples:
                ctx = TaskExecutionContext(run_id="oracle", dataset_id=did, profile="advanced-v2-extended",
                                           generation=suite.suite.generation)
                request = task.build_request(sample, ctx)
                if cap.spec.task_id == "coding":
                    assert "reference" not in request.input and "tests" not in request.input
                    continue
                result_ = task.evaluate(sample, inference(oracle(cap.spec.task_id, sample.expected)), ctx)
                primary = next(m.name for m in cap.spec.metrics if m.primary)
                assert result_.valid, sample.sample_id
                assert next(m.value for m in result_.metrics if m.name == primary) == 1, sample.sample_id
