from __future__ import annotations

import io
from dataclasses import replace
from pathlib import Path

from benchmark_core import InferenceResult
from PIL import Image

from imagegen_bench.efficiency_evidence import prepare_review, read_cases
from imagegen_bench.interpolation import LanczosProvider, VerifiedProvider
from imagegen_bench.pipelines import build_efficiency_plan
from imagegen_bench.runner import execute_run_plan

ROOT = Path(__file__).resolve().parents[1]


class FakeNativeOrSR:
    def __init__(self, model, store, calls):
        self.model = model
        self.store = store
        self.calls = calls

    def generate(self, request):
        self.calls.append(request.request_id)
        size = int(self.model.benchmark_mapping["target_size"])
        image = Image.new("RGB", (size, size), (15, 30, 45))
        source = request.content[0].media if self.model.base_model_key else None
        buf = io.BytesIO()
        image.save(buf, format="PNG")
        artifact = self.store.persist_bytes(
            artifact_id=request.request_id, media_type="image", data=buf.getvalue(),
            mime_type="image/png", width=size, height=size,
        )
        return InferenceResult(
            provider_id=self.model.provider_key, model_id=self.model.model_id,
            raw_output=None, output_artifacts=(artifact,), latency_ms=1.0,
            metadata={"kandinsky_imagesr": {"source_artifact_id": source.media_id}}
            if source else {},
        )


def test_local_efficiency_smoke_without_network(tmp_path):
    plan = build_efficiency_plan(ROOT, "efficiency_smoke")
    plan = replace(plan, prompts=plan.prompts[:1])
    calls = []

    def factory(model, store, environ):
        del environ
        provider = (LanczosProvider(model, store) if model.provider_type == "pillow-lanczos"
                    else FakeNativeOrSR(model, store, calls))
        return VerifiedProvider(model, provider)

    rows = execute_run_plan(
        plan, output_dir=tmp_path, environ={}, provider_factory=factory, checkpoint=True,
    )
    assert len(rows) == 16
    assert all(r["valid"] for r in rows)
    assert len(calls) == 12
    run = tmp_path / rows[0]["run_id"]
    cases = read_cases(run)
    assert len(cases) == 1
    assert sum(r["final_candidate"] for r in next(iter(cases.values()))) == 12
    assert prepare_review(cases)["pairs"]
    restored = execute_run_plan(
        plan, output_dir=tmp_path, environ={}, provider_factory=factory,
        checkpoint=True, resume_dir=run,
    )
    assert len(restored) == 16
    assert len(calls) == 12
    assert read_cases(run) == cases
