"""V2-only stricter output contracts, preserving v1 evaluators."""

import re
from collections.abc import Mapping
from dataclasses import replace
from fractions import Fraction

from benchmark_core import InferenceError, MetricResult

from .classification import CalibratedIntentClassificationTask
from .grounded_qa import GroundedQaTask
from .reasoning import MathematicalReasoningTask

_THOUSANDS = re.compile(r"^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$")
_FRACTION = re.compile(r"^([+-]?\d+(?:\.\d+)?)\s*/\s*([+-]?\d+(?:\.\d+)?)$")


def numeric_value(value: object) -> Fraction | None:
    """Exact value of an integer, decimal or a/b answer; None when not purely numeric.

    "3", "3/1" and "6/2" are the same value; "6,000" is a thousands separator only
    in the unambiguous 1,234,567 pattern (a decimal comma is never guessed).
    """
    text = str(value).strip()
    if _THOUSANDS.match(text):
        text = text.replace(",", "")
    match = _FRACTION.match(text)
    try:
        if match:
            denominator = Fraction(match.group(2))
            return None if denominator == 0 else Fraction(match.group(1)) / denominator
        return Fraction(text)
    except (ValueError, ZeroDivisionError):
        return None


class MathematicalReasoningV2Task(MathematicalReasoningTask):
    """Compare numeric answers by exact value, so equivalent forms are not format errors.

    The schema puts a short ``work`` field before the answer, so a model without a native thinking
    mode can still compute step by step; only the answer field is ever scored.
    """

    def build_request(self, sample, context):
        request = super().build_request(sample, context)
        work_field = self.spec.options.get("work_field")
        if not work_field:
            return request
        output_field = self._option("output_field")
        schema = {
            **request.response_schema,
            # Property order matters for constrained decoding: the work is generated before the answer.
            "properties": {work_field: {"type": "string"}, output_field: {"type": "string"}},
            "required": [work_field, output_field],
        }
        return replace(request, response_schema=schema)

    @staticmethod
    def _normalized(value: object) -> str:
        number = numeric_value(value)
        if number is None:
            return MathematicalReasoningTask._normalized(value)
        return f"{number.numerator}/{number.denominator}"


_PASSAGE_ID = re.compile(r"^\[([A-Za-z0-9_-]+)\]", re.MULTILINE)


def passage_ids(sample_input: object) -> set[str] | None:
    context = sample_input.get("context") if isinstance(sample_input, Mapping) else None
    return set(_PASSAGE_ID.findall(context)) if isinstance(context, str) else None


def evidence_scores(predicted: set[str], acceptable: list[list[str]],
                    known: set[str] | None = None) -> dict[str, float]:
    """Best match of the cited IDs against any acceptable minimal evidence set."""
    best = {"exact": 0.0, "supported": 0.0, "precision": 0.0, "recall": 0.0}
    fabricated = known is not None and bool(predicted - known)
    for ids in map(set, acceptable):
        hit = len(ids & predicted)
        best["exact"] = max(best["exact"], float(predicted == ids))
        # One redundant citation of a real passage is tolerated; citing every passage or a
        # passage that does not exist is not grounding.
        supported = ids <= predicted and len(predicted - ids) <= 1 and not fabricated
        best["supported"] = max(best["supported"], float(supported))
        best["precision"] = max(best["precision"], hit / len(predicted) if predicted else float(not ids))
        best["recall"] = max(best["recall"], hit / len(ids) if ids else 1.0)
    return best


class GroundedQaV2Task(GroundedQaTask):
    """Answer correctness and evidence quality, scored separately and then combined.

    Unanswerable cases are correct whenever the model abstains (the answer text and citations are
    ignored). Answerable cases need the right answer and a cited set containing an acceptable minimal
    set, with at most one redundant ID. Exact, precision and recall evidence metrics stay diagnostic.
    """

    def evaluate(self, sample, inference, context):
        base = super().evaluate(sample, inference, context)
        prediction = inference.normalized_output
        cited = prediction.get("evidence_ids") if isinstance(prediction, Mapping) else None
        cited = set(cited) if base.valid and isinstance(cited, list) else set()
        expected = sample.expected
        scores = evidence_scores(cited, expected["acceptable_evidence_sets"], passage_ids(sample.input))
        answer_correct = bool(next(m.value for m in base.metrics if m.name == "qa_correct"))
        if expected["answerable"]:
            grounded = base.valid and answer_correct and bool(scores["supported"])
        else:
            answer_correct = bool(base.valid and prediction.get("abstain") is True)
            grounded = answer_correct
        changes = {
            "evidence_exact_match": scores["exact"] if base.valid else 0.0,
            "grounded_correct": float(grounded),
            "qa_correct": float(answer_correct),
            "parse_valid": float(base.valid),
        }
        extra = () if not expected["answerable"] else (
            MetricResult(name="evidence_supported", value=scores["supported"] if base.valid else 0.0),
            MetricResult(name="evidence_precision", value=scores["precision"] if base.valid else 0.0),
            MetricResult(name="evidence_recall", value=scores["recall"] if base.valid else 0.0),
        )
        return replace(
            base,
            metrics=tuple(
                MetricResult(name=m.name, value=changes[m.name], primary=m.primary)
                if m.name in changes
                else m
                for m in base.metrics
            ) + extra,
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
            return self._with_routing_metrics(replace(result, error="Label not in the allowed taxonomy"),
                                              sample, None)
        return self._with_routing_metrics(super().evaluate(sample, inference, context), sample,
                                          response.get(self._option("output_field")))

    def _with_routing_metrics(self, result, sample, prediction):
        """Split OOS detection from in-scope routing so 'never out-of-scope' cannot hide at 50%.

        oos_detected is defined only on out-of-scope cases and in_scope_label_correct / false_oos
        only on in-scope cases (None elsewhere); oos_correct stays the primary per-case outcome.
        """
        oos_label = self._option("oos_label")
        prediction = prediction if result.valid else None
        expected_oos = sample.expected == oos_label
        predicted_oos = prediction == oos_label
        metrics = tuple(replace(m, primary=True) if m.name == "oos_correct" else m for m in result.metrics)
        return replace(result, metrics=metrics + (
            MetricResult(name="oos_detected", value=float(predicted_oos) if expected_oos else None),
            MetricResult(name="false_oos", value=None if expected_oos else float(predicted_oos)),
            MetricResult(name="in_scope_label_correct",
                         value=None if expected_oos else float(prediction == sample.expected)),
        ))
