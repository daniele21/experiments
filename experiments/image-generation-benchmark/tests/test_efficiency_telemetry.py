from imagegen_bench.resource_telemetry import summarize_trial


def test_missing_diagnostics_are_not_zero_or_unified_memory():
    assert summarize_trial([])["sampled_peak_python_rss_bytes"] is None
    result = summarize_trial([
        {"python_rss_bytes": 100, "sd_server_rss_bytes": None, "available_bytes": 20},
        {"python_rss_bytes": 150, "sd_server_rss_bytes": 80, "available_bytes": 10},
    ])
    assert result["sampled_peak_python_rss_bytes"] == 150
    assert result["sampled_peak_sd_server_rss_bytes"] == 80
    assert result["sd_server_rss_bytes_coverage"] == 1
    assert result["sampled_min_host_reclaimable_bytes"] == 10
    assert result["peak_pipeline_memory_bytes"] is None
    assert result["energy_j"] is None
