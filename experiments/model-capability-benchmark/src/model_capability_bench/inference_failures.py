"""Classify unambiguous transport failures without changing model-output scores."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

_TECHNICAL_KINDS = {"configuration", "authentication", "timeout", "transport"}


def _http_error_status(value: Any) -> int | None:
    return value if type(value) is int and 400 <= value <= 599 else None


def provider_http_error_metadata(exc: Exception) -> dict[str, int]:
    """Record SDK HTTP status, not the potentially sensitive response body."""
    status = _http_error_status(getattr(exc, "status_code", None))
    return {"provider_http_status": status} if status is not None else {}


def is_legacy_openai_connection_failure(record: Mapping[str, Any]) -> bool:
    """Recover only explicit SDK connection/timeout errors with no model output.

    Older OpenAI-compatible runs classified these as generic provider errors
    and evaluated them as invalid responses. Never retry actual generated
    answers, parse errors, or ambiguous provider failures under this rule.
    """
    message = record.get("error_message")
    return (
        record.get("error_kind") == "provider"
        and record.get("valid") is False
        and "raw_output" in record
        and record["raw_output"] is None
        and "normalized_output" in record
        and record["normalized_output"] is None
        and isinstance(message, str)
        and message.startswith(("APIConnectionError: ", "APITimeoutError: "))
    )


def record_technical_inference_failure(
    inference: Any, evidence_store: Any, case_id: str, attempt: int,
    *, metadata: dict[str, Any],
) -> bool:
    """Fail a case after raw evidence is persisted, before task evaluation.

    A generic provider error without typed transport/status evidence can also
    mean legacy output-parsing failure. Keep that ambiguous category unchanged.
    """
    error = inference.error
    if error is None:
        return False
    status = _http_error_status(inference.metadata.get("provider_http_status"))
    if status is None:
        status = _http_error_status(error.details.get("status_code"))
    if error.kind not in _TECHNICAL_KINDS and status is None:
        return False
    failure_metadata = {**metadata, "provider_error_kind": error.kind}
    if status is not None:
        failure_metadata["provider_http_status"] = status
    evidence_store.fail_case(
        case_id, attempt, stage="provider",
        error=RuntimeError(f"{error.kind}: {error.message}"),
        metadata=failure_metadata,
    )
    return True
