"""Advanced-only evidence-aware QA; no change to the historical QA evaluator."""
from collections.abc import Mapping
from dataclasses import replace

from benchmark_core import InferenceResult, MetricResult, Sample, TaskExecutionContext

from .qa_abstention import QaAbstentionTask


class GroundedQaTask(QaAbstentionTask):
    def build_request(self, sample: Sample, context: TaskExecutionContext):
        request = super().build_request(sample, context)
        schema = {
            **request.response_schema,
            "properties": {**request.response_schema["properties"], "evidence_ids": {
                "type": "array", "items": {"type": "string"}, "uniqueItems": True,
            }},
            "required": ["answer", "abstain", "evidence_ids"],
        }
        return replace(request, response_schema=schema)

    def evaluate(self, sample: Sample, inference: InferenceResult, context: TaskExecutionContext):
        base = super().evaluate(sample, inference, context)
        prediction = inference.normalized_output
        expected = sample.expected
        evidence = prediction.get("evidence_ids") if isinstance(prediction, Mapping) else None
        valid = bool(base.valid and isinstance(evidence, list)
                     and all(isinstance(item, str) for item in evidence)
                     and len(evidence) == len(set(evidence)))
        evidence_correct = bool(valid and set(evidence) == set(expected["evidence_ids"]))
        answer_correct = any(m.name == "qa_correct" and m.value == 1 for m in base.metrics)
        if expected["answerable"] is False:
            answer_correct = answer_correct and prediction.get("answer") == "" if valid else False
        return replace(
            base, valid=valid, error=base.error or (None if valid else "Invalid evidence IDs"),
            metrics=tuple(MetricResult(name=m.name, value=m.value) for m in base.metrics) + (
                MetricResult(name="evidence_exact_match", value=float(evidence_correct)),
                MetricResult(name="grounded_correct", value=float(valid and answer_correct and evidence_correct),
                             primary=True),
            ),
        )
