from __future__ import annotations

from collections.abc import Mapping

from benchmark_core import (
    InferenceRequest,
    InferenceResult,
    MetricResult,
    Sample,
    TaskExecutionContext,
    TaskResult,
    TaskSpec,
)

from model_capability_bench.coding import judge, sandbox
from model_capability_bench.coding.evaluate import MAX_CODE_CHARS, analyse, evaluate_functional


class CodingTask:
    def __init__(self, spec: TaskSpec):
        self._spec = spec

    @property
    def spec(self) -> TaskSpec:
        return self._spec

    def build_request(self, sample: Sample, context: TaskExecutionContext) -> InferenceRequest:
        return InferenceRequest(
            request_id=f"{context.run_id}:coding:{sample.sample_id}",
            input={**sample.input, "output_contract": self.spec.options["instruction"]},
            system_prompt=self.spec.options["instruction"],
            response_schema={
                "type": "object",
                "properties": {"code": {"type": "string"}},
                "required": ["code"],
                "additionalProperties": False,
            },
            generation=context.generation,
            task_metadata={
                "task_id": "coding",
                "task_version": self.spec.version,
                "prompt_id": self.spec.prompt_id,
                "prompt_version": self.spec.prompt_version,
                "dataset_id": context.dataset_id,
            },
        )

    def evaluate(
        self, sample: Sample, inference: InferenceResult, context: TaskExecutionContext
    ) -> TaskResult:
        normalized = inference.normalized_output
        code = normalized.get("code") if isinstance(normalized, Mapping) else None
        parsed = bool(
            inference.valid
            and isinstance(code, str)
            and code.strip()
            and len(code) <= MAX_CODE_CHARS
        )
        static = (
            analyse(code)
            if parsed
            else {
                "syntax_valid": 0,
                "code_lines": None,
                "cyclomatic_complexity": None,
                "static_risk_count": None,
            }
        )
        functional = {"pass_at_1": 0, "test_pass_rate": 0, "runtime_error": 0, "timeout": 0}
        review = {
            "status": "not_applicable",
            "rubric": judge.RUBRIC_VERSION,
            "prompt_sha256": judge.PROMPT_SHA256,
        }
        eligible = bool(parsed and static["syntax_valid"])
        if eligible:
            options = self.spec.options
            identity = sandbox.preflight(options["sandbox_image"])
            functional = evaluate_functional(
                code,
                sample.expected,
                image=options["sandbox_image"],
                timeout=options["sandbox_timeout_seconds"],
            )
            review = judge.review_code(sample.input, code, model=options["judge_model"])
        else:
            identity = None
        available = review["status"] == "completed"
        # Qualified rate uses all cases, with missing reviews for functional passes UNKNOWN.
        qualified = (
            0
            if not functional["pass_at_1"]
            else (
                int(
                    review["engineering_score"] >= self.spec.options["qualified_threshold"]
                    and not review["review"]["blocking_issue"]
                )
                if available
                else None
            )
        )
        values = {
            **static,
            **functional,
            "judge_available": int(available),
            "judge_eligible": int(eligible),
            "engineering_score": review.get("engineering_score"),
            "qualified_solution": qualified,
            "qualified_known": int(qualified is not None),
            "judge_latency_ms": review.get("latency_ms"),
            "judge_input_tokens": review.get("input_tokens"),
            "judge_output_tokens": review.get("output_tokens"),
        }
        for name in judge.WEIGHTS:
            values["judge_" + name] = (
                review["review"]["dimensions"][name]["score"] / 4 if available else None
            )
        metrics = tuple(
            MetricResult(name=m.name, value=values.get(m.name), primary=m.primary)
            for m in self.spec.metrics
        )
        return TaskResult(
            task_id=self.spec.task_id,
            sample_id=sample.sample_id,
            metrics=metrics,
            # No code, tests, judge prose in public projection: immutable raw/eval retain local evidence.
            prediction={
                "status": "pass" if functional["pass_at_1"] else "fail",
                "judge": review["status"],
            },
            expected={"contract": "all selected tests pass"},
            valid=parsed,
            error=None if parsed else "Missing, invalid or oversized code field",
            metadata={
                "dataset_id": context.dataset_id,
                "sandbox": identity,
                "functional": functional,
                "static": static,
                "judge": review,
            },
        )
