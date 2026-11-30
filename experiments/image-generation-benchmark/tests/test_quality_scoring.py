from imagegen_bench.quality_scoring import build_schedule, preference_counts


def test_connected_schedule_and_same_source_edges():
    rows = [
        {"pipeline_id": name, "artifact_id": name, "valid": True,
         "final_candidate": True, "actual_size": [1024, 1024],
         "generator": "flux", "treatment": treatment, "source_sha256": source}
        for name, treatment, source in [
            ("native", "native", "a"), ("sr", "kandinsky", "b"),
            ("lanczos", "lanczos", "b"), ("other", "native", "c"),
        ]
    ]
    rows.append({**rows[0], "pipeline_id": "invalid", "valid": False})
    pairs = build_schedule({"case": rows}, 42)
    assert pairs == build_schedule({"case": list(reversed(rows))}, 42)
    edges = {frozenset([p["pipeline_a"], p["pipeline_b"]]) for p in pairs}
    assert frozenset(["sr", "lanczos"]) in edges
    assert all("invalid" not in edge for edge in edges)


def test_ties_and_skips():
    assert preference_counts(["win", "loss", "tie", "skip"]) == {
        "wins": 1, "losses": 1, "ties": 1, "n": 3, "preference": 0.5,
    }
    assert preference_counts(["skip"])["preference"] is None
