from __future__ import annotations

import math
from collections.abc import Mapping
from typing import Any


def native_llama_timings(response: Any) -> dict[str, Any]:
    """Normalize native completion timings only, never infer TTFT from prefill.

    v1.1.1 server_slot_stats::to_json names; cache_n is the cached prompt
    count, prompt_n is the processed count. No rates derived from usage.
    """
    timings = getattr(response, "timings", None)
    if not isinstance(timings, Mapping):
        extra = getattr(response, "model_extra", None)
        timings = extra.get("timings") if isinstance(extra, Mapping) else None
    if not isinstance(timings, Mapping):
        return {}
    result: dict[str, Any] = {"source": "llama.cpp:response.timings"}
    for native, field in (
        ("prompt_ms", "prefill_ms"),
        ("predicted_ms", "decode_ms"),
        ("prompt_per_second", "prefill_tokens_per_second"),
        ("predicted_per_second", "decode_tokens_per_second"),
    ):
        value = timings.get(native)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            try:
                if math.isfinite(value) and value >= 0:
                    result[field] = float(value)
            except OverflowError:
                continue
    for native, field in (("cache_n", "cached_prompt_tokens"), ("prompt_n", "processed_prompt_tokens"),
                          ("predicted_n", "generated_tokens")):
        value = timings.get(native)
        if type(value) is int and 0 <= value <= 2**63 - 1:
            result[field] = value
    return result if len(result) > 1 else {}
