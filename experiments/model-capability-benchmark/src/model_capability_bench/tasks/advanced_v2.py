"""V2-only stricter output contracts, preserving v1 evaluators."""

from collections.abc import Mapping
from dataclasses import replace

from benchmark_core import InferenceError, MetricResult

from .classification import CalibratedIntentClassificationTask
from .grounded_qa import GroundedQaTask


class GroundedQaV2Task(GroundedQaTask):
    def evaluate(self, sample, inference, context):
        base = super().evaluate(sample, inference, context)
        prediction = inference.normalized_output
        evidence = prediction.get("evidence_ids") if isinstance(prediction, Mapping) else None
        correct = bool(
            base.valid
            and any(
                set(evidence) == set(ids) for ids in sample.expected["acceptable_evidence_sets"]
            )
        )
        answer_correct = bool(next(m.value for m in base.metrics if m.name == "qa_correct"))
        if not sample.expected["answerable"]:
            answer_correct = bool(base.valid and prediction.get("answer") == "" and answer_correct)
        changes = {
            "evidence_exact_match": float(correct),
            "grounded_correct": float(base.valid and answer_correct and correct),
            "qa_correct": float(answer_correct),
            "parse_valid": float(base.valid),
        }
        return replace(
            base,
            metrics=tuple(
                MetricResult(name=m.name, value=changes[m.name], primary=m.primary)
                if m.name in changes
                else m
                for m in base.metrics
            ),
        )


class StrictCalibratedIntentTask(CalibratedIntentClassificationTask):
    def evaluate(self, sample, inference, context):
        response = inference.normalized_output
        valid_label = isinstance(response, Mapping) and response.get(
            self._option("output_field")
        ) in (*self._labels(sample, context), self._option("oos_label"))
        if not valid_label:
            result = super().evaluate(
                sample,
                replace(
                    inference,
                    valid=False,
                    error=InferenceError(
                        kind="invalid_response", message="Label not in the allowed taxonomy"
                    ),
                ),
                context,
            )
            return replace(result, error="Label not in the allowed taxonomy")
        return super().evaluate(sample, inference, context)
