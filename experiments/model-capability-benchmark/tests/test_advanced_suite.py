from collections import Counter
from pathlib import Path

from benchmark_core import InferenceResult, TaskExecutionContext

from model_capability_bench.analytics.comparison_scope import ADVANCED_SIGNATURES
from model_capability_bench.observability import benchmark_signature
from model_capability_bench.runner.capability_data import load_capability_datasets
from model_capability_bench.runner.planning import plan_benchmark
from model_capability_bench.suite import load_capability_suite

ROOT = Path(__file__).resolve().parents[1]


def test_advanced_frozen_catalog_and_oracle(tmp_path):
    core = load_capability_suite(ROOT)
    advanced = load_capability_suite(ROOT, suite_name="advanced")
    assert core.suite.suite_id == "capability-core" and core.suite.version == "3"
    assert advanced.suite.suite_id == "capability-advanced" and advanced.suite.version == "1"
    assert advanced.suite.default_profile == "advanced"
    assert plan_benchmark(advanced, profile_id="advanced")["planned_cases_per_model"] == 300
    assert plan_benchmark(advanced, profile_id="smoke")["planned_cases_per_model"] == 60
    for cap in advanced.resolved_capabilities:
        task = advanced.tasks.get(cap.spec.task_id)
        loaded = load_capability_datasets(suite=advanced, capability=cap,
            profile=advanced.profiles["advanced"], profile_id="advanced",
            cache_dir=tmp_path, seed=42, cache={})
        assert benchmark_signature(suite_id=advanced.suite.suite_id, suite_version=advanced.suite.version,
            capability=cap, task=task, loaded_datasets=loaded, profile_id="advanced",
            generation=advanced.suite.generation, seed=42) == ADVANCED_SIGNATURES[cap.spec.capability_id]
        for dataset_id, dataset in loaded.items():
            assert len(dataset.samples) == 60
            assert Counter(s.metadata["difficulty"] for s in dataset.samples) == {
                "medium":20, "hard":20, "challenge":20}
            if cap.spec.capability_id == "advanced-oos-calibration":
                assert Counter(s.expected == "other" for s in dataset.samples) == {True:30, False:30}
            for sample in dataset.samples:
                ctx = TaskExecutionContext(run_id="oracle", dataset_id=dataset_id,
                    profile="advanced", generation=advanced.suite.generation)
                task.build_request(sample, ctx)
                expected = sample.expected
                tid = cap.spec.task_id
                if tid == "grounded-qa":
                    output = {"answer":expected["answer"], "abstain":not expected["answerable"],
                              "evidence_ids":expected["evidence_ids"]}
                elif tid == "intent-classification":
                    output = {"label":expected}
                elif tid == "calibrated-intent-classification":
                    output = {"label":expected,"confidence":1.0}
                elif tid == "mathematical-reasoning":
                    output = {"answer":expected}
                else:
                    output = expected
                result = task.evaluate(sample, InferenceResult(provider_id="test",model_id="oracle",
                    raw_output=output,normalized_output=output,latency_ms=1), ctx)
                primary = next(m.name for m in cap.spec.metrics if m.primary)
                assert result.valid
                assert next(m.value for m in result.metrics if m.name == primary) == 1, sample.sample_id
                if tid == "grounded-qa" and expected["answerable"]:
                    wrong = {**output,"evidence_ids":[]}
                    outcome = task.evaluate(sample, InferenceResult(provider_id="test",model_id="oracle",
                        raw_output=wrong,normalized_output=wrong,latency_ms=1),ctx)
                    assert next(m.value for m in outcome.metrics if m.name=="grounded_correct")==0
                if tid == "calibrated-intent-classification":
                    wrong = {"label":expected,"confidence":2.0}
                    outcome = task.evaluate(sample, InferenceResult(provider_id="test",model_id="oracle",
                        raw_output=wrong,normalized_output=wrong,latency_ms=1),ctx)
                    assert next(m.value for m in outcome.metrics if m.name=="oos_correct")==0


def test_advanced_runner_projection_and_scope_end_to_end(tmp_path):
    import json

    from model_capability_bench.analytics.dashboard_export import export_dashboard_data
    from model_capability_bench.analytics.projector import project_results
    from model_capability_bench.runner import CapabilityRunner, EvidenceStore, RunnerConfig
    from model_capability_bench.runner.manifest import write_run_artifacts

    advanced = load_capability_suite(ROOT, suite_name="advanced")
    outputs = {}
    for cap in advanced.resolved_capabilities:
        loaded = load_capability_datasets(suite=advanced, capability=cap,
            profile=advanced.profiles["advanced"], profile_id="advanced",
            cache_dir=tmp_path, seed=42, cache={})
        for result in loaded.values():
            for sample in result.samples:
                e = sample.expected
                tid = cap.spec.task_id
                outputs[sample.sample_id] = (
                    {"answer":e["answer"],"abstain":not e["answerable"],"evidence_ids":e["evidence_ids"]}
                    if tid=="grounded-qa" else {"label":e,"confidence":1.0}
                    if tid=="calibrated-intent-classification" else {"label":e}
                    if tid=="intent-classification" else {"answer":e}
                    if tid=="mathematical-reasoning" else e)

    class Oracle:
        provider_id = "fixture"
        def generate(self, request):
            output = outputs[request.request_id.rsplit(":",1)[1]]
            return InferenceResult(provider_id="fixture",model_id="oracle",raw_output=output,
                                   normalized_output=output,latency_ms=1)
    class Runtime:
        def configure_reasoning(self, controls):
            # This deterministic oracle has no real reasoning decoder; implement
            # the runtime configuration contract to exercise the production runner.
            if controls:
                assert controls.get("reasoning_budget") in (64, 128, 256, 512)
        def prepare(self, model): return Oracle()
        def release(self, model): pass

    run_dir = tmp_path / "runs" / "advanced-fixture"
    config = RunnerConfig(run_group="fixture",profile="advanced",run_id="advanced-fixture",
                          model_keys=("qwen3.5-2b-q4km",),seed=42)
    runner = CapabilityRunner(suite=advanced,runtime_resolver=lambda model: Runtime(),
        evidence_store=EvidenceStore(run_dir),cache_dir=tmp_path,
        environ={"KORGIS_BASE_URL":"http://fake.local/v1"})
    summary = runner.run(config)
    assert summary.planned_cases == summary.completed_cases == 300
    write_run_artifacts(suite=advanced,config=config,summary=summary,output_dir=run_dir)
    manifest=json.loads((run_dir/"run_manifest.json").read_text())
    assert "suite-advanced.yaml" in manifest["config_checksums"]
    projection=project_results(results_root=tmp_path)
    assert projection.projected_runs==1
    export=export_dashboard_data(database_path=Path(projection.database_path),output_dir=tmp_path/"dashboard")
    snapshot=json.loads(Path(export["bundle"]).read_text())
    scopes=snapshot["overview"]["comparison_scopes"]
    assert not scopes["core"]["decision"]["model_summaries"]
    assert scopes["advanced"]["coverage"][0]["eligible"]
    assert scopes["advanced"]["decision"]["model_summaries"][0]["overall_quality_score"] == 100
    assert len(scopes["advanced"]["binary_evidence"]) == 5
    diag = scopes["advanced"]["diagnostics"]
    assert diag["schema_version"] == "1"
    assert len(diag["cells"]) == 5
    assert diag["models"][0]["n"] == diag["models"][0]["correct"] == 300
    assert diag["models"][0]["correct_per_hour"] == 3600000
    assert diag["models"][0]["sla"]["1"] == 1
    assert diag["models"][0]["output_tokens_per_correct"] is None
    assert all("raw_output" not in c for cell in diag["cells"] for c in cell["cases"].values())
    assert len(snapshot["runs"]) == 1 and len(snapshot["models"]) == 1

    # Project four experimental configurations of the SAME model; historical evidence
    # and canonical standard-run identity must survive the incremental export.
    from model_capability_bench.analytics.advanced_configurations import (
        QWEN_MODEL,
        campaign_coverage,
    )
    from model_capability_bench.analytics.publication import _check_integrity
    from model_capability_bench.analytics.publication_coverage import compare_coverage
    from model_capability_bench.model_card_sampling import (
        card_configuration_id,
        resolve_card_sampling,
    )

    settings, sampling = resolve_card_sampling(ROOT, (QWEN_MODEL,))
    campaign = "fixture-budget-advanced"
    for budget in (64, 128, 256, 512):
        inference = {**settings, "max_output_tokens": 2048, "reasoning_budget": budget}
        configuration_id = card_configuration_id(
            inference, {**sampling, "runtime": {}, "sweep_id": "reasoning-budget"}
        )
        config = RunnerConfig(
            run_group=campaign, profile="advanced", run_id=f"budget-{budget}",
            model_keys=(QWEN_MODEL,), seed=42, configuration_id=configuration_id,
            inference_config=inference, metadata={
                **sampling, "experiment_kind": "sensitivity", "sweep_id": "reasoning-budget",
                "sweep_label": f"reasoning_budget={budget}", "is_baseline": budget == 64,
                "changed_dimension": None if budget == 64 else "inference.reasoning_budget",
            },
        )
        run_dir = tmp_path / "runs" / config.run_id
        runner = CapabilityRunner(suite=advanced, runtime_resolver=lambda model: Runtime(),
            evidence_store=EvidenceStore(run_dir), cache_dir=tmp_path,
            environ={"KORGIS_BASE_URL": "http://fake.local/v1"})
        summary = runner.run(config)
        assert summary.planned_cases == summary.completed_cases == 300, (run_dir / "events.jsonl").read_text()[-4000:]
        write_run_artifacts(suite=advanced, config=config, summary=summary, output_dir=run_dir)

    projection = project_results(results_root=tmp_path)
    assert projection.projected_runs == 4
    export = export_dashboard_data(database_path=Path(projection.database_path),
                                   output_dir=tmp_path / "dashboard")
    candidate = json.loads(Path(export["bundle"]).read_text())
    assert compare_coverage(snapshot, candidate)["coverage_ok"]
    assert _check_integrity(snapshot, candidate) == []
    assert candidate["overview"]["comparison_scopes"]["core"] == scopes["core"]
    aligned = candidate["overview"]["comparison_scopes"]["advanced"]
    configs = [m for m in aligned["decision"]["model_summaries"] if m.get("source_model_signature")]
    assert sorted(m["reasoning_budget"] for m in configs) == [64, 128, 256, 512]
    assert len({m["model_signature"] for m in configs}) == 4
    assert len({m["source_model_signature"] for m in configs}) == 1
    assert all(m["observed_case_count"] == 300 and m["overall_quality_score"] == 100 for m in configs)
    assert len(aligned["binary_evidence"]) == 25
    for m in configs:
        assert m["source_model_signature"] in candidate["models"]
        assert m["model_signature"] not in candidate["models"]
        cells = [c for c in aligned["binary_evidence"] if c["model_signature"] == m["model_signature"]]
        assert len(cells) == 5
        assert all(c["source_benchmark_signature"] != c["benchmark_signature"] for c in cells)
        archived = candidate["runs"][m["source_run_id"]]["cells"]
        assert {c["benchmark_signature"] for c in archived} == {c["source_benchmark_signature"] for c in cells}
    assert campaign_coverage(candidate, campaign)["coverage_ok"]

    # Standard model-card runs are distinct from legacy sampling and must be
    # admitted for any reviewed exact alias, not just Qwen budget sweeps.
    from model_capability_bench.analytics.advanced_configurations import (
        missing_historical_configurations,
        model_card_coverage,
    )

    publisher_keys = ("loyal-6gb", "loyal-6gb-thinking", "lfm3-1.7b-q8")
    for model_key in publisher_keys:
        settings, sampling = resolve_card_sampling(ROOT, (model_key,))
        config = RunnerConfig(
            run_group="fixture-general-card", profile="advanced",
            run_id=f"standard-card-{model_key}", model_keys=(model_key,), seed=42,
            configuration_id=card_configuration_id(settings, sampling),
            inference_config=settings, metadata=sampling,
        )
        run_dir = tmp_path / "runs" / config.run_id
        runner = CapabilityRunner(suite=advanced, runtime_resolver=lambda model: Runtime(),
            evidence_store=EvidenceStore(run_dir), cache_dir=tmp_path,
            environ={"KORGIS_BASE_URL": "http://fake.local/v1"})
        summary = runner.run(config)
        assert summary.planned_cases == summary.completed_cases == 300
        write_run_artifacts(suite=advanced, config=config, summary=summary, output_dir=run_dir)

    projection = project_results(results_root=tmp_path)
    assert projection.projected_runs == len(publisher_keys)
    export = export_dashboard_data(database_path=Path(projection.database_path),
                                   output_dir=tmp_path / "dashboard")
    updated = json.loads(Path(export["bundle"]).read_text())
    assert compare_coverage(candidate, updated)["coverage_ok"]
    assert _check_integrity(candidate, updated) == []
    assert missing_historical_configurations(candidate, updated) == []
    assert campaign_coverage(updated, campaign)["coverage_ok"]
    assert model_card_coverage(updated, list(publisher_keys))["coverage_ok"]
    assert updated["overview"]["comparison_scopes"]["core"] == scopes["core"]
    aligned = updated["overview"]["comparison_scopes"]["advanced"]
    publisher = [m for m in aligned["decision"]["model_summaries"] if m["model_key"] in publisher_keys]
    assert len(publisher) == len(publisher_keys)
    frontier = {p["model_signature"]: p for p in aligned["frontier"]["points"]}
    for m in publisher:
        assert m["result_policy"] == "reviewed-model-card"
        assert m["reasoning_budget"] is None
        assert m["overall_quality_score"] == 100
        assert m["observed_case_count"] == 300
        assert m["source_model_signature"] in updated["models"]
        assert m["model_signature"] not in updated["models"]
        assert m["source_run_id"] in updated["runs"]
        assert frontier[m["model_signature"]]["source_run_id"] == m["source_run_id"]
        cells = [c for c in aligned["binary_evidence"] if c["model_signature"] == m["model_signature"]]
        assert len(cells) == 5
        assert {c["source_benchmark_signature"] for c in cells} == {
            c["benchmark_signature"] for c in updated["runs"][m["source_run_id"]]["cells"]
        }
    assert len(aligned["binary_evidence"]) == 40
