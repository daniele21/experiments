from model_capability_bench.analytics.diagnostics import (
    build_diagnostics,
    diagnostic_case,
    inference_details,
    summarize_cases,
)


def test_reported_reasoning_only_and_finish_allowlist():
    assert inference_details({"output_tokens": 30, "metadata": {
        "reasoning_tokens_reported": 12, "finish_reason": "length",
    }}) == (12, "length")
    assert inference_details({"output_tokens": 30, "raw_output": {"usage": {
        "completion_tokens_details": {"reasoning_tokens": 7}},
        "choices": [{"finish_reason": "stop"}],
    }}) == (7, "stop")
    assert inference_details({"output_tokens": 5, "metadata": {
        "reasoning_tokens_reported": 6, "finish_reason": "arbitrary private text",
    }}) == (None, None)
    assert inference_details({"output_tokens":30,"raw_output":{"reasoning_content":"some text"}})==(None,None)


def case(**changes):
    return {"inference_valid":True,"evaluation_valid":True,"latency_ms":1000,
            "output_tokens":20,"reasoning_tokens":5,**changes}


def test_diagnostics_cannot_credit_invalid_legacy_predictions():
    correct=diagnostic_case(case(),1)
    wrong=diagnostic_case(case(latency_ms=2000),0)
    invalid=diagnostic_case(case(evaluation_valid=False),1)
    timeout=diagnostic_case(case(inference_valid=False,error_kind="timeout",latency_ms=4000),1)
    truncated=diagnostic_case(case(finish_reason="length"),1)
    assert [r["category"] for r in (correct,wrong,invalid,timeout,truncated)]==[
        "correct","wrong_answer","invalid_output","timeout","truncated"]
    summary=summarize_cases([correct,wrong,invalid,timeout,truncated])
    assert summary["n"]==5 and summary["correct"]==1
    assert summary["correct_per_hour"]==400
    assert summary["output_tokens_per_correct"]==100
    assert summary["sla"]["1"]==.2
    assert "raw_output" not in correct


def test_missing_counter_means_unknown_not_zero():
    a=diagnostic_case(case(latency_ms=0,output_tokens=None,reasoning_tokens=None),1)
    b=diagnostic_case(case(),0)
    summary=summarize_cases([a,b])
    assert summary["correct_per_hour"] is None
    assert summary["output_tokens_per_correct"] is None
    assert summary["sla"]=={}
    assert summary["latency_observed"]==1
    assert summary["reasoning_tokens_observed"]==1
    assert summary["reasoning_tokens_mean_observed"]==5
    assert summarize_cases([])["correct_per_hour"] is None
    payload=build_diagnostics([{"model_signature":"x","cases":{"1":a}},{"model_signature":"x","cases":{"2":b}}])
    assert payload["schema_version"]=="1"
    assert payload["models"][0]["n"]==2


def test_task_secondary_metrics_and_selective_risk_use_top_label_not_oos():
    a = diagnostic_case(case(),1,{"confidence":.95,"accuracy":0,"answerability_accuracy":1})
    b = diagnostic_case(case(latency_ms=2000),1,{"confidence":.6,"accuracy":1})
    invalid = diagnostic_case(case(evaluation_valid=False),1,{"confidence":.99,"accuracy":1})
    s = summarize_cases([a,b,invalid])
    assert s["correct"] == 2 and s["confidence_observed"] == 2
    high = next(p for p in s["risk_coverage"] if p["threshold"]==.9)
    assert high["accepted"]==1 and high["coverage"]==1/3 and high["risk"]==1
    assert s["latency_p99_ms_observed"] == 1980
    assert s["secondary_metrics"]["answerability_accuracy"]=={"n":1,"mean":1}

def test_case_filter_metadata_is_preserved_without_raw_output():
    result = diagnostic_case(case(dataset_id="dataset-a", family="math", difficulty="hard",
                                  challenge_type="multi-hop", raw_output={"private": "text"}), 1)
    assert result["dataset_id"] == "dataset-a"
    assert result["case_family"] == "math"
    assert result["difficulty"] == "hard"
    assert result["challenge_type"] == "multi-hop"
    assert "raw_output" not in result
