from pathlib import Path

from imagegen_bench.pipelines import build_efficiency_plan
from imagegen_bench.readiness import inspect_readiness

ROOT = Path(__file__).resolve().parents[1]
PLAN = build_efficiency_plan(ROOT, "efficiency_smoke")
KEYS = {m.model_id for m in PLAN.models if m.provider_type == "korgis-image"}


def test_readiness_only_reads_and_checks_installed_weights(tmp_path):
    weights = tmp_path / "weights.gguf"
    weights.write_bytes(b"fixture")
    calls = []

    def request(method, path, payload):
        calls.append(method)
        assert method == "GET" and payload is None
        if path == "/v1/models":
            return {"data": [{"key": sorted(KEYS)[0]}]}
        if path == "/api/v1/models/registry":
            return {"models": [{"key": k, "downloaded": True,
                                "backend": "stable_diffusion_cpp_image"} for k in KEYS]}
        return {"models": {k: {"active_requests": 0} for k in KEYS}}

    env = {"KANDINSKY_IMAGESR_GGUF_PATH": str(weights)}
    report = inspect_readiness(PLAN, env, request, managed=True,
                               module_available=lambda _: True, output_dir=tmp_path)
    assert report["ready_for_probe"]
    assert report["inference_calls"] == 0
    assert calls == ["GET", "GET", "GET"]
    report = inspect_readiness(PLAN, env, request, managed=False,
                               module_available=lambda _: False, output_dir=tmp_path)
    assert not report["ready_for_probe"]
    assert any("not resident" in b for b in report["blockers"])
    assert any("Missing Python module" in b for b in report["blockers"])
