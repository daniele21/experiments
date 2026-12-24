from model_capability_bench.analytics.comparison_scope import (
    ADVANCED_COUNTS,
    ADVANCED_SIGNATURES,
    CORE_COUNTS,
    CORE_SIGNATURES,
    select_scope,
    wilson,
)


def cells(signature, counts=CORE_COUNTS, signatures=CORE_SIGNATURES, profile="core"):
    return [{"model_signature":signature,"model_key":"same-key","capability_id":cap,
             "benchmark_signature":signatures[cap],"profile":profile,
             "sample_count":n,"primary_value":0.9,"run_id":signature+cap,
             "status":"COMPLETED","completed_at_utc":"2026-01-01"}
            for cap,n in counts.items()]


def test_fixed_scope_rejects_partial_and_other_lineages_even_if_all_caps_present():
    complete = cells("good")
    partial = cells("partial")
    partial[0]["sample_count"] = 20
    mismatched = cells("mismatch")
    mismatched[0]["benchmark_signature"] = "other"
    mixed = cells("mixed")
    mixed[0]["generation_policy"] = {"mixed_generation": True}
    _, aligned, rows = select_scope(complete+partial+mismatched+mixed, "core")
    assert {r["model_signature"] for r in rows if r["eligible"]} == {"good"}
    assert len(aligned) == 17


def test_advanced_does_not_change_core_and_core_does_not_enter_advanced():
    core = cells("same-signature")
    advanced = cells("same-signature", ADVANCED_COUNTS, ADVANCED_SIGNATURES, "advanced")
    assert select_scope(core+advanced,"core") == select_scope(core,"core")
    assert select_scope(core+advanced,"advanced") == select_scope(advanced,"advanced")


def test_wilson_not_certainty_at_ceiling():
    assert wilson(0,0) is None
    low, high = wilson(60,60)
    assert 0.9 < low < high <= 1
