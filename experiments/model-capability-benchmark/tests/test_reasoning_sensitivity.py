import duckdb

from model_capability_bench.analytics.projector import _create_schema
from model_capability_bench.analytics.sensitivity import build_sensitivity_payload


def test_sensitivity_uses_campaign_and_capability_specific_evidence():
    db = duckdb.connect()
    _create_schema(db)
    for run_id, group, baseline, score, latency in (
        ("a", "pilot", True, .5, 10), ("b", "pilot", False, .6, 20),
        ("c", "full", True, .9, 100),
    ):
        db.execute("INSERT INTO runs (run_id,run_group,profile,seed,suite_version) VALUES (?,?,?,?,?)",
                   [run_id, group, "core", 42, "1"])
        db.execute("""INSERT INTO run_configurations
            (run_id,configuration_id,sweep_id,label,is_baseline,experiment_kind,inference_json,runtime_json)
            VALUES (?,?,?,?,?,?,?,?)""",
            [run_id, run_id, "reasoning-effort", run_id, baseline, "sensitivity", "{}", "{}"])
        for cap, ms in (("math", latency), ("intent", latency * 100)):
            db.execute("""INSERT INTO benchmark_cells
                (run_id,model_key,model_signature,capability_id,primary_value,status)
                VALUES (?,?,?,?,?,?)""", [run_id, "m", "sig", cap, score, "COMPLETED"])
            db.execute("""INSERT INTO cases
                (run_id,case_id,attempt,model_key,capability_id,inference_valid,latency_ms,output_tokens)
                VALUES (?,?,?,?,?,?,?,?)""", [run_id, cap, 1, "m", cap, True, ms, ms])
    rows = build_sensitivity_payload(db)["points"]
    p = next(p for p in rows if p["run_id"] == "b" and p["capability_id"] == "math")
    assert p["latency_p50_ms"] == 20
    assert p["output_tokens_avg"] == 20
    assert abs(p["quality_delta_vs_baseline"] - .1) < 1e-8
    assert p["latency_delta_pct_vs_baseline"] == 100
