import base64
import json
import pickle
import zlib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from benchmark_core import InferenceResult, Sample, TaskExecutionContext

from model_capability_bench.analytics.coding_insights import SIGNATURES, summarize
from model_capability_bench.coding import judge, sandbox
from model_capability_bench.coding.evaluate import analyse, evaluate_functional
from model_capability_bench.coding.prepare import OUTPUT, private_cases
from model_capability_bench.observability.signatures import benchmark_signature
from model_capability_bench.runner.capability_data import load_capability_datasets
from model_capability_bench.runner.planning import plan_benchmark
from model_capability_bench.suite import load_capability_suite

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def suite():
    return load_capability_suite(ROOT, suite_name="coding")


def test_separate_plans(suite):
    assert plan_benchmark(suite, profile_id="advanced")["planned_cases_per_model"] == 60
    assert plan_benchmark(suite, profile_id="smoke")["planned_cases_per_model"] == 12
    advanced = load_capability_suite(ROOT, suite_name="advanced")
    assert len(advanced.resolved_capabilities) == 5
    assert plan_benchmark(advanced, profile_id="advanced")["planned_cases_per_model"] == 300


def test_frozen_corpus(suite):
    if not OUTPUT.exists():
        pytest.skip("Prepare verified upstream datasets to check pinned materialization")
    cap = suite.resolved_capabilities[0]
    for profile, count in (("smoke", 12), ("advanced", 60)):
        data = load_capability_datasets(
            suite=suite,
            capability=cap,
            profile=suite.profiles[profile],
            profile_id=profile,
            cache_dir=ROOT / "data/cache",
            seed=42,
            cache={},
        )
        assert len(data["advanced-coding-v1"].samples) == count
        assert (
            benchmark_signature(
                suite_id=suite.suite.suite_id,
                suite_version=suite.suite.version,
                capability=cap,
                task=suite.tasks.get("coding"),
                loaded_datasets=data,
                profile_id=profile,
                generation=suite.suite.generation,
                seed=42,
            )
            == SIGNATURES[profile]
        )


def test_private_test_decoder_never_unpickles():
    value = [{"input": "1", "output": "2", "testtype": "stdin"}]
    assert (
        private_cases(base64.b64encode(zlib.compress(pickle.dumps(json.dumps(value)))).decode())
        == value
    )
    with pytest.raises(ValueError):
        private_cases(base64.b64encode(zlib.compress(pickle.dumps(len))).decode())


def test_sandbox_boundary(suite):
    command = sandbox.docker_command(
        suite.tasks.get("coding").spec.options["sandbox_image"], "test"
    )
    assert "--network=none" in command and "--read-only" in command and "--cap-drop=ALL" in command
    assert "--memory=512m" in command and "--pull=never" in command and "--user" in command
    assert "--privileged" not in command and "--volume" not in command and "-v" not in command
    assert "65534:65534" in command


@pytest.mark.parametrize("prefix", ["", "docker.io/library/", "library/"])
def test_docker_digest_aliases_on_desktop(suite, prefix):
    image = suite.tasks.get("coding").spec.options["sandbox_image"]
    inspected = [{"RepoDigests": [prefix + image], "Id": "sha256:test", "Architecture": "arm64"}]
    with patch(
        "model_capability_bench.coding.sandbox.subprocess.check_output",
        return_value=json.dumps(inspected).encode(),
    ):
        assert sandbox.preflight(image)["architecture"] == "arm64"
    inspected[0]["RepoDigests"] = [prefix + image[:-1] + ("a" if image[-1] != "a" else "b")]
    with (
        patch(
            "model_capability_bench.coding.sandbox.subprocess.check_output",
            return_value=json.dumps(inspected).encode(),
        ),
        pytest.raises(sandbox.SandboxUnavailable),
    ):
        sandbox.preflight(image)


def test_objective_function_and_reference_separation():
    expected = {
        "mode": "function",
        "entry_point": "solve",
        "tests": [{"args": [1]}],
        "reference": "def solve(a):return a+1",
    }
    calls = []

    def execute(payload, **kw):
        calls.append(payload)
        return {"status": "ok", "results": [{"value": 2 if "a+1" in payload["code"] else 3}]}

    with patch("model_capability_bench.coding.evaluate.execute", side_effect=execute):
        result = evaluate_functional(
            "def solve(a):return a+2", expected, image="frozen", timeout=10
        )
    assert result["pass_at_1"] == 0 and result["test_pass_rate"] == 0
    assert calls[1] == {
        "mode": "function",
        "entry_point": "solve",
        "inputs": [[1]],
        "code": "def solve(a):return a+2",
    }


def test_broken_reference_is_technical_not_bad_model():
    expected = {
        "mode": "function",
        "entry_point": "solve",
        "tests": [{"args": [1]}],
        "reference": "bad",
    }
    with (
        patch("model_capability_bench.coding.evaluate.execute", return_value={"status": "timeout"}),
        pytest.raises(sandbox.SandboxUnavailable),
    ):
        evaluate_functional("def solve(a):return a+2", expected, image="frozen", timeout=10)


def test_stdin_wrong_and_timeout():
    expected = {
        "mode": "stdin",
        "tests": [{"stdin": "1", "expected": "2"}, {"stdin": "2", "expected": "4"}],
    }
    with patch(
        "model_capability_bench.coding.evaluate.execute",
        return_value={
            "status": "ok",
            "results": [{"status": "ok", "stdout": "2\n"}, {"status": "timeout"}],
        },
    ):
        result = evaluate_functional("print(2)", expected, image="frozen", timeout=10)
    assert result["pass_at_1"] == 0 and result["test_pass_rate"] == 0.5 and result["timeout"] == 1


def test_review_validation_and_blinding():
    reviewed = {
        "dimensions": {
            k: {"score": 3, "evidence": "one specific observation"} for k in judge.WEIGHTS
        },
        "blocking_issue": False,
        "summary": "Evidence-based review",
    }
    request = {}

    def create(**kwargs):
        request.update(kwargs)
        return SimpleNamespace(
            model="judge",
            status="completed",
            output_text=json.dumps(reviewed),
            usage=SimpleNamespace(input_tokens=42, output_tokens=25),
            id="review",
        )

    client = SimpleNamespace(responses=SimpleNamespace(create=create))
    result = judge.review_code(
        {"problem": "Implement solve"}, "def solve():return 1", model="judge", client=client
    )
    assert result["engineering_score"] == 0.75 and result["status"] == "completed"
    assert request["store"] is False
    assert set(json.loads(request["input"])) == {"requirements", "candidate_source"}
    reviewed["dimensions"]["design"]["score"] = 9
    result = judge.review_code(
        {"problem": "Implement solve"}, "def solve():return 1", model="judge", client=client
    )
    assert (
        result["status"] == "unavailable"
        and "engineering_score" not in result
        and result["raw_review"]
    )


def test_task_is_functional_only_even_if_api_key_exists(suite, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-a-real-credential")
    task = suite.tasks.get("coding")
    sample = Sample("one", {"problem": "Return 1"}, {"mode": "function", "tests": []})
    context = TaskExecutionContext("run", "advanced-coding-v1", "smoke")
    invalid = InferenceResult(
        provider_id="test",
        model_id="test",
        raw_output="",
        normalized_output={},
        latency_ms=1,
        valid=True,
    )
    result = task.evaluate(sample, invalid, context)
    assert {m.name: m.value for m in result.metrics}["pass_at_1"] == 0
    assert "qualified_solution" not in {m.name for m in result.metrics}
    assert result.metadata["judge"] == {"status": "deferred"}
    valid = InferenceResult(
        provider_id="test",
        model_id="test",
        raw_output="",
        normalized_output={"code": "def solve():return 1"},
        latency_ms=1,
        valid=True,
    )
    with (
        patch("model_capability_bench.tasks.coding.sandbox.preflight", return_value={}),
        patch(
            "model_capability_bench.tasks.coding.evaluate_functional",
            return_value={"pass_at_1": 1, "test_pass_rate": 1, "timeout": 0, "runtime_error": 0},
        ),
        patch(
            "model_capability_bench.coding.judge.review_code",
            side_effect=AssertionError("No paid review allowed"),
        ) as review,
    ):
        result = task.evaluate(sample, valid, context)
        review.assert_not_called()
    metrics = {m.name: m.value for m in result.metrics}
    assert metrics["pass_at_1"] == 1 and "qualified_solution" not in metrics
    assert "engineering_score" not in metrics
    assert result.metadata["judge"] == {"status": "deferred"}
    assert "code" not in result.prediction


def test_summary_deferred_reviews_are_never_scored():
    row = {
        "run_id": "run",
        "model_key": "m",
        "model_signature": "sig",
        "execution_signature": "exec",
        "profile": "smoke",
        "benchmark_signature": SIGNATURES["smoke"],
        "status": "COMPLETED",
        "sample_count": 12,
        "failure_count": 0,
    }
    cases = [
        {
            "run_id": "run",
            "case_id": str(i),
            "attempt": 1,
            "sample_id": str(i),
            "family": "code-generation",
            "difficulty": "medium",
            "latency_ms": 10,
        }
        for i in range(12)
    ]
    metrics = {("run", str(i), 1, "pass_at_1"): 1 for i in range(12)}
    s = summarize(row, cases, metrics)
    assert s["eligible"] and s["functional_score"] == 1 and s["qualified_rate"] is None
    assert s["qualified_known"] == 0 and s["engineering_score"] is None
    metrics = {("run", str(i), 1, "pass_at_1"): 0 for i in range(12)}
    s = summarize(row, cases, metrics)
    assert s["eligible"] and s["functional_score"] == 0 and s["qualified_rate"] is None
    row["benchmark_signature"] = (
        "sha256:benchmark:410f694b46ed9a16b48e14fc57a2f29168ba0b925655b62949aca70a1e83037f"
    )
    assert not summarize(row, cases, metrics)["eligible"]
    row["benchmark_signature"] = SIGNATURES["smoke"]
    row["failure_count"] = 1
    assert not summarize(row, cases, metrics)["eligible"]


def test_static_metrics_do_not_execute_code():
    code = "import subprocess\ndef solve(x):\n    if x: return 1\n    return 0"
    result = analyse(code)
    assert result["static_risk_count"] == 1 and result["cyclomatic_complexity"] == 2


def test_mocked_runner_projection_keeps_coding_independent(tmp_path, suite):
    if not OUTPUT.exists():
        pytest.skip("Prepare verified upstream datasets to exercise runner")
    from model_capability_bench.analytics.dashboard_export import export_dashboard_data
    from model_capability_bench.analytics.projector import project_results
    from model_capability_bench.runner import CapabilityRunner, EvidenceStore, RunnerConfig
    from model_capability_bench.runner.manifest import write_run_artifacts

    class Provider:
        provider_id = "fixture"

        def generate(self, request):
            assert "reference" not in request.input and "tests" not in request.input
            return InferenceResult(
                provider_id="fixture",
                model_id="fixture",
                raw_output={"code": "def solve(): return 'PRIVATE_CODE_SENTINEL'"},
                normalized_output={"code": "def solve(): return 'PRIVATE_CODE_SENTINEL'"},
                latency_ms=1,
            )

    class Runtime:
        def prepare(self, model):
            return Provider()

        def release(self, model):
            pass

    config = RunnerConfig(
        run_group="fixture",
        profile="smoke",
        run_id="coding-fixture",
        model_keys=("qwen3.5-2b-q4km",),
        seed=42,
    )
    folder = tmp_path / "runs" / "coding-fixture"
    runner = CapabilityRunner(
        suite=suite,
        runtime_resolver=lambda model: Runtime(),
        evidence_store=EvidenceStore(folder),
        cache_dir=tmp_path,
        environ={"KORGIS_BASE_URL": "http://fake.local/v1"},
    )
    with (
        patch("model_capability_bench.tasks.coding.sandbox.preflight", return_value={}),
        patch(
            "model_capability_bench.tasks.coding.evaluate_functional",
            return_value={"pass_at_1": 1, "test_pass_rate": 1, "timeout": 0, "runtime_error": 0},
        ),
        patch(
            "model_capability_bench.coding.judge.review_code",
            side_effect=AssertionError("No paid review allowed"),
        ) as review,
    ):
        summary = runner.run(config)
        review.assert_not_called()
    assert summary.planned_cases == summary.completed_cases == 12
    write_run_artifacts(suite=suite, config=config, summary=summary, output_dir=folder)
    manifest = json.loads((folder / "run_manifest.json").read_text())
    assert "suite-coding.yaml" in manifest["config_checksums"]
    projection = project_results(results_root=tmp_path)
    result = export_dashboard_data(
        database_path=Path(projection.database_path), output_dir=tmp_path / "dashboard"
    )
    public = Path(result["bundle"]).read_text()
    assert "PRIVATE_CODE_SENTINEL" not in public and "PRIVATE_REVIEW_SENTINEL" not in public
    payload = json.loads(public)["overview"]
    assert not payload["comparison_scopes"]["advanced"]["decision"]["model_summaries"]
    rows = payload["coding"]["rows"]
    assert len(rows) == 1 and rows[0]["eligible"] and rows[0]["functional_score"] == 1
    assert rows[0]["qualified_rate"] is None and rows[0]["engineering_score"] is None
    assert payload["coding"]["judge_status"] == "deferred"
    assert payload["coding"]["judge_model"] is None


@pytest.mark.parametrize("api_key_present", [False, True])
def test_cli_local_validate_without_judge_key(monkeypatch, api_key_present):
    if not OUTPUT.exists():
        pytest.skip("Prepare verified upstream datasets to check coding preflight")
    from model_capability_bench.cli import main

    monkeypatch.delenv("MCB_CODING_JUDGE_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    if api_key_present:
        monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-a-real-credential")
    monkeypatch.setenv("KORGIS_BASE_URL", "http://127.0.0.1:1235/v1")
    monkeypatch.setattr(
        "sys.argv",
        ["model-bench", "--suite", "coding", "validate-config", "--models", "qwen3.5-2b-q4km"],
    )
    with (
        patch("model_capability_bench.coding.sandbox.preflight", return_value={}),
        patch(
            "model_capability_bench.coding.judge.enforce_config",
            side_effect=AssertionError("No judge prerequisites"),
        ) as judge_preflight,
        patch(
            "model_capability_bench.coding.judge.review_code",
            side_effect=AssertionError("No paid review allowed"),
        ) as review,
    ):
        assert main() == 0
        judge_preflight.assert_not_called()
        review.assert_not_called()


def test_cli_blocks_remote_candidate_before_preflight(suite, monkeypatch):
    from model_capability_bench.cli import main

    remote = next(
        m.model.model_key for m in suite.models.select() if m.runtime.deployment != "local"
    )
    monkeypatch.setattr(
        "sys.argv", ["model-bench", "--suite", "coding", "validate-config", "--models", remote]
    )
    with patch("model_capability_bench.coding.sandbox.preflight") as docker:
        with pytest.raises(ValueError, match="API candidate models are disabled"):
            main()
        docker.assert_not_called()


def test_deferred_review_requires_explicit_payment_confirmation(monkeypatch, tmp_path):
    from model_capability_bench.coding.review_run import main

    monkeypatch.setattr(
        "sys.argv",
        [
            "review_run",
            "--run-dir",
            str(tmp_path / "run"),
            "--output",
            str(tmp_path / "out.jsonl"),
            "--judge-model",
            "judge",
        ],
    )
    with patch("model_capability_bench.coding.judge.enforce_config") as key:
        with pytest.raises(SystemExit) as exc:
            main()
        assert exc.value.code == 2
        key.assert_not_called()
    assert not (tmp_path / "out.jsonl").exists()
